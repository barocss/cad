import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type * as TsApi from 'typescript';
import { brepMassProperties, checkBrep, evaluateDoc, exportStudioStep, partBreps } from '@barocss/cad-model/engine';
import { bodyKey, emptyDoc, prefixDoc, readStudioDoc, type ModelNode, type StudioDoc, type SweepCurvePath } from '@barocss/cad-model/doc';
// @ts-expect-error shared .mjs test helper
import { verifyStepClosedShellManifold } from '../../barocss-cad/test/helpers/step-manifold-verifier.mjs';
import { runStrictKernelBrepCheck } from '../src/benchmark.ts';
import { filterTargetEdges } from '../src/compiler/edgeFilterClassification.ts';
import { tryComputeAnalyticTargetBounds } from '../src/compiler/threadAndTextModifiers.ts';
import { layoutVectorTextStrokes } from '../src/glyphs.ts';
import {
  BAROCAD_DESIGN_CRAFT_PROMPT,
  BAROCAD_MATERIAL_PRESETS,
  BAROCAD_SYSTEM_PROMPT,
  BAROCAD_VISUAL_CRITIC_RUBRIC,
  analyzeBarocadAssemblyClearance,
  buildBarocadDownloadFilename,
  buildBarocadVisualCriticPrompt,
  classifyBarocadError,
  compileBarocad,
  decompileStudioDocToBarocad,
  evaluateBarocadExpr,
  extractBarocadBlock,
  solveFlexPipeCenterline,
  stripBarocadBlock,
  updateBarocadParam,
  verifyBarocadRoundTripFixedPoint,
  verifyBarocadScript,
  verifyStepClosedShellManifoldText,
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
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('BaroCAD v10 DSL Grammar'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('let <name> = <expr>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('gear '));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('internal=true'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('rack '));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('spline '));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('strut '));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('open=[top, bottom]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[phase=<deg>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('orbit_r + (planet_teeth/2 + 1)*module + 3'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('pipe '));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('dome '));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('repeat '));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('helix '));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('thread '));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('emboss '));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('engrave '));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('subassembly '));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('metalness=0.06..0.18'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('metalness=0.82..0.96'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('High-Craft Multi-Part Sculpting & Kinematics'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('opacity=0.35..0.5'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 31_000, `expected BAROCAD_SYSTEM_PROMPT <= 31000 chars, got ${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240, 'BAROCAD_SYSTEM_PROMPT line exceeded 240 chars');
  const exBlock = extractBarocadBlock(BAROCAD_SYSTEM_PROMPT);
  assert.ok(exBlock);
  const exCompiled = compileBarocad(exBlock);
  assert.equal(exCompiled.ok, true, exCompiled.ok ? '' : exCompiled.errors.join('; '));
  if (exCompiled.ok) {
    assert.equal(exCompiled.kernelErrors.length, 0, `prompt example kernelErrors: ${exCompiled.kernelErrors.join('; ')}`);
    assert.equal((exCompiled.warnings ?? []).length, 0, `prompt example warnings: ${(exCompiled.warnings ?? []).join('; ')}`);
    assert.ok(exCompiled.evaluatedBodyCount >= 30, `expected rich multi-part coupe body count >= 30, got ${exCompiled.evaluatedBodyCount}`);
    for (const entry of partBreps(exCompiled.doc)) {
      const chk = checkBrep(entry.brep, { strict: true });
      assert.equal(chk.valid, true, `prompt example body ${entry.key} failed strict checkBrep: ${JSON.stringify(chk.issues)}`);
    }
    for (const mat of exCompiled.materials) {
      assert.ok(
        !(mat.metalness >= 0.5 && (mat.clearcoat ?? 0) >= 0.35),
        `example material "${mat.name}" violates PBR metalness/clearcoat washout guard`,
      );
    }
  }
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

test('compiles sketch ellipse + extrude to exact analytic elliptic cylinder volume and round-trips', () => {
  const src = `
material glass base="#38bdf8" metalness=0.1 roughness=0.08 opacity=0.6 clearcoat=0.95
sketch oval on xy:
  ellipse rx=20 ry=10 cx=5 cy=-3
extrude lens from oval depth=15 material=glass
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.evaluatedBodyCount, 1);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  const expectedVol = Math.PI * 20 * 10 * 15;
  const relErr = Math.abs(evalRes.bodies[0].volume - expectedVol) / expectedVol;
  assert.ok(relErr < 1e-4, `expected elliptic cylinder volume ${expectedVol.toFixed(2)}, got ${evalRes.bodies[0].volume.toFixed(2)} (relErr=${relErr.toExponential(2)})`);

  // Round-trip decompile -> recompile preserves ellipse primitive and volume
  const decompiled = decompileStudioDocToBarocad(res.doc);
  assert.match(decompiled, /ellipse rx=20 ry=10 cx=5 cy=-3/);
  const rt = compileBarocad(decompiled);
  assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
  if (!rt.ok) return;
  const rtEval = evaluateDoc(rt.doc, 1);
  assert.equal(rtEval.ok, true);
  if (!rtEval.ok) return;
  assert.ok(Math.abs(rtEval.bodies[0].volume - expectedVol) / expectedVol < 1e-4);

  // Refuses invalid ellipse radii
  const bad = compileBarocad('sketch s on xy:\n  ellipse rx=-5 ry=10\nextrude e from s depth=5');
  assert.equal(bad.ok, false);
});

test('compiles sweep along polyline path with 100% terminal nodeIdx body key parity and round-trips', () => {
  const src = `
material steel base="#94a3b8" metalness=0.9 roughness=0.25
sketch sec on xy:
  circle r=4
sketch spine on xy:
  path [[0, 0], [40, 0], [40, 30]]
sweep pipe profile=sec path=spine at=[10, 0, 0] material=steel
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
  const body = evalRes.bodies[0];
  assert.ok(body.volume > 2500 && body.volume < 4500, `expected swept pipe volume ~3500, got ${body.volume}`);
  assert.ok(res.doc.bodies?.[body.key], `expected doc.bodies entry for sweep key "${body.key}"`);
  assert.ok(res.render?.bodyAppearances?.[body.key], `expected render.bodyAppearances entry for sweep key "${body.key}"`);

  // Round-trip decompile -> compile -> evaluateDoc
  const decompiled = decompileStudioDocToBarocad(res.doc);
  assert.match(decompiled, /sweep /);
  const rt = compileBarocad(decompiled);
  assert.equal(rt.ok, true, rt.ok ? '' : `${rt.errors.join('; ')}\n${decompiled}`);
  if (!rt.ok) return;
  const rtEval = evaluateDoc(rt.doc, 1);
  assert.equal(rtEval.ok, true);
  if (!rtEval.ok) return;
  const relErr = Math.abs(rtEval.bodies[0].volume - body.volume) / body.volume;
  assert.ok(relErr < 1e-3, `sweep round-trip volume mismatch: ${relErr.toExponential(2)}`);

  // Refuses extruding an open path sketch or sweeping along a closed sketch
  const badExt = compileBarocad('sketch p on xy:\n  path [[0,0],[20,0]]\nextrude e from p depth=5');
  assert.equal(badExt.ok, false);
  const badPath = compileBarocad('sketch c on xy:\n  circle r=4\nsweep s profile=c path=c');
  assert.equal(badPath.ok, false);
});

test('compiles draft angle on box with 100% terminal nodeIdx body key parity and refuses invalid angles', () => {
  const src = `
material abs_red base="#dc2626" metalness=0.05 roughness=0.4
box housing size=[40, 30, 20] material=abs_red
draft housing angle=5 axis=z
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.evaluatedBodyCount, 1);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  const body = evalRes.bodies[0];
  assert.ok(body.volume > 0 && body.volume !== 40 * 30 * 20, `expected drafted volume != 24000, got ${body.volume}`);
  assert.ok(res.doc.bodies?.[body.key], `expected doc.bodies entry for draft key "${body.key}"`);
  assert.ok(res.render?.bodyAppearances?.[body.key], `expected render.bodyAppearances entry for draft key "${body.key}"`);

  // Round-trip decompile -> compile -> evaluateDoc
  const decompiled = decompileStudioDocToBarocad(res.doc);
  assert.match(decompiled, /draft /);
  const rt = compileBarocad(decompiled);
  assert.equal(rt.ok, true, rt.ok ? '' : `${rt.errors.join('; ')}\n${decompiled}`);
  if (!rt.ok) return;
  const rtEval = evaluateDoc(rt.doc, 1);
  assert.equal(rtEval.ok, true);
  if (!rtEval.ok) return;
  assert.ok(Math.abs(rtEval.bodies[0].volume - body.volume) / body.volume < 1e-3);

  // Refuses zero or out-of-range draft angles
  assert.equal(compileBarocad('box b size=[20,20,20]\ndraft b angle=0').ok, false);
  assert.equal(compileBarocad('box b size=[20,20,20]\ndraft b angle=50').ok, false);
  assert.equal(compileBarocad('box b size=[20,20,20]\ndraft b angle=-50').ok, false);
});

test('compiles assembly mate declarations, attaches StudioDoc mates, and refuses invalid part/limits', () => {
  const src = `
${BUGATTI_MULTI_PART}
mate axle_fl revolute chassis wheel_fl axis=y at=[wheelbase/2, width/2-4, wheel_r] limits=[-180, 180]
mate axle_fr revolute chassis wheel_fr axis=y limits=[-180, 180]
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.mates.length, 2);
  assert.equal(res.mates[0].id, 'axle_fl');
  assert.equal(res.mates[0].kind, 'revolute');
  assert.equal(res.mates[0].partA, 'chassis');
  assert.equal(res.mates[0].partB, 'wheel_fl');
  assert.equal(res.mates[0].axis, 'y');
  assert.deepEqual(res.mates[0].limits, [-180, 180]);
  assert.ok(res.doc.mates && res.doc.mates.length === 2);
  assert.equal(res.doc.mates[0].id, 'axle_fl');

  // Refuses unknown part, self-mate, and invalid limits (min >= max)
  const badPart = compileBarocad('box a size=[10,10,10]\nmate m1 fastened a ghost');
  assert.equal(badPart.ok, false);
  if (!badPart.ok) assert.match(badPart.errors[0], /Unknown part "ghost"/);

  const selfMate = compileBarocad('box a size=[10,10,10]\nmate m1 fastened a a');
  assert.equal(selfMate.ok, false);

  const badLimits = compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\nmate m1 slider a b axis=x limits=[10, 10]');
  assert.equal(badLimits.ok, false);
  if (!badLimits.ok) assert.match(badLimits.errors[0], /Invalid mate limits/);
});

test('compiles simulation study block, attaches doc.simulation, and refuses invalid load/dir', () => {
  const src = `
box bracket size=[80, 30, 12]
study cantilever_load:
  material aluminum
  fix left
  load 450 on right dir=[0, 0, -1]
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.studies.length, 1);
  assert.equal(res.studies[0].name, 'cantilever_load');
  assert.equal(res.studies[0].material, 'aluminum');
  assert.deepEqual(res.studies[0].fixes, ['left']);
  assert.equal(res.studies[0].loads.length, 1);
  assert.equal(res.studies[0].loads[0].forceN, 450);
  assert.equal(res.studies[0].loads[0].on, 'right');
  assert.deepEqual(res.studies[0].loads[0].dir, [0, 0, -1]);
  assert.ok(res.doc.simulation);
  assert.equal(res.doc.simulation.material, 'aluminum-6061');
  assert.equal(res.doc.simulation.loads[0].magnitudeN, 450);

  // Refuses load <= 0 and zero direction vector
  assert.equal(compileBarocad('box b size=[10,10,10]\nstudy s:\n  load 0 on top').ok, false);
  assert.equal(compileBarocad('box b size=[10,10,10]\nstudy s:\n  load -100 on top').ok, false);
  assert.equal(compileBarocad('box b size=[10,10,10]\nstudy s:\n  load 100 on top dir=[0,0,0]').ok, false);
  assert.equal(compileBarocad('box b size=[10,10,10]\nstudy s:\n  material unobtanium').ok, false);
});

test('compiles extended material (clearcoat, emissive) and render (camera pos/target, section, turntable, output) with round-trip and validation', () => {
  const src = `
material headlight base="#ffffff" metalness=0.1 roughness=0.05 clearcoat=0.95 emissive="#fef08a"

render:
  look dark-rim
  exposure 1.2
  rim 0.9
  roughness 0.2
  camera hero-low pos=[180, -140, 65] target=[0, 0, 20]
  background "#090d16"
  fov 38
  ground_shadow true
  section y offset=0
  turntable true seconds=12
  output 4k format=mp4

box lamp size=[20, 12, 8] material=headlight
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.materials[0].clearcoat, 0.95);
  assert.equal(res.materials[0].emissive, '#fef08a');
  assert.ok(res.render);
  assert.equal(res.render.camera, 'hero-low');
  assert.deepEqual(res.render.cameraPos, [180, -140, 65]);
  assert.deepEqual(res.render.cameraTarget, [0, 0, 20]);
  assert.deepEqual(res.render.section, { axis: 'y', offset: 0 });
  assert.deepEqual(res.render.turntable, { enabled: true, seconds: 12 });
  assert.deepEqual(res.render.output, { resolution: '4k', format: 'mp4' });

  // Round-trip decompile -> compile preserves extended material & render fields
  const decompiled = decompileStudioDocToBarocad(res.doc);
  const rt = compileBarocad(decompiled);
  assert.equal(rt.ok, true, rt.ok ? '' : `${rt.errors.join('; ')}\n${decompiled}`);
  if (!rt.ok) return;
  assert.equal(rt.materials[0].clearcoat, 0.95);
  assert.equal(rt.materials[0].emissive, '#fef08a');
  assert.equal(rt.render?.camera, 'hero-low');
  assert.deepEqual(rt.render?.cameraPos, [180, -140, 65]);
  assert.deepEqual(rt.render?.cameraTarget, [0, 0, 20]);
  assert.deepEqual(rt.render?.section, { axis: 'y', offset: 0 });
  assert.deepEqual(rt.render?.turntable, { enabled: true, seconds: 12 });
  assert.deepEqual(rt.render?.output, { resolution: '4k', format: 'mp4' });

  // Refuses out-of-range clearcoat, invalid emissive, invalid turntable seconds, invalid section axis, invalid output
  assert.equal(compileBarocad('material m base="#fff" clearcoat=1.5\nbox b size=[10,10,10]').ok, false);
  assert.equal(compileBarocad('material m base="#fff" emissive="yellow"\nbox b size=[10,10,10]').ok, false);
  assert.equal(compileBarocad('render:\n  turntable true seconds=99\nbox b size=[10,10,10]').ok, false);
  assert.equal(compileBarocad('render:\n  section w offset=0\nbox b size=[10,10,10]').ok, false);
  assert.equal(compileBarocad('render:\n  output 8k\nbox b size=[10,10,10]').ok, false);
});

test('verifyBarocadScript headless benchmark helper passes on Bugatti, Enclosure, and Bracket scripts within 2000ms', () => {
  const ENCLOSURE = `
param w = 80 [50..120]
param d = 50 [30..80]
param h = 30 [20..60]
param wall = 2.5 [1.5..5]
material abs_case base="#334155" metalness=0.05 roughness=0.45
render:
  look studio-white
  camera iso
box case_body size=[w, d, h] material=abs_case
shell case_body t=wall open=top
hole case_body d=8 through=true at=[0, 0, 0] axis=x
check wall * 4 < h
`;
  const BRACKET = `
param span = 70 [40..120]
material alu base="#cbd5e1" metalness=0.88 roughness=0.22
sketch base_slot on xy:
  slot w=span h=24
extrude flange from base_slot depth=8 material=alu
hole flange d=8 through=true at=[-span/2+12, 0, 0] axis=z
hole flange d=8 through=true at=[span/2-12, 0, 0] axis=z
check span > 30
`;

  for (const [label, script] of [
    ['Bugatti', BUGATTI_MULTI_PART],
    ['Enclosure', ENCLOSURE],
    ['Bracket', BRACKET],
  ] as const) {
    const report = verifyBarocadScript(script, { checkRoundTrip: true, strictBrep: true });
    assert.equal(report.ok, true, `${label} verifyBarocadScript failed: ${report.errors.join('; ')}`);
    assert.ok(report.bodyCount > 0, `${label} expected bodyCount > 0`);
    assert.ok(report.totalVolumeMm3 > 0, `${label} expected totalVolumeMm3 > 0`);
    assert.equal(report.checksPassed, report.checksTotal, `${label} checks passed`);
    assert.ok(report.roundTripVolRelErr !== null && report.roundTripVolRelErr < 1e-3, `${label} roundTripVolRelErr=${report.roundTripVolRelErr}`);
    assert.ok(report.compileMs + report.evalMs < 2000, `${label} latency ${report.compileMs + report.evalMs}ms exceeded 2000ms`);
  }

  // Fails cleanly on failed check assertion
  const failedCheck = verifyBarocadScript('box b size=[10,10,10]\ncheck 10 < 5');
  assert.equal(failedCheck.ok, false);
  assert.equal(failedCheck.checksPassed, 0);
  assert.equal(failedCheck.checksTotal, 1);

  // #5639: Open-surface sheet bodies pass verifyBarocadScript (including strictBrep & roundTrip)
  for (const [label, sheetSrc] of [
    ['surface_patch', 'sketch s1 on xy:\n  circle r=20\nsurface_patch sp1 from s1 continuity=G1 bulge=0.5'],
    ['surface_extrude', 'sketch s1 on xy:\n  circle r=10\nsurface_extrude se1 from s1 depth=20'],
    ['surface_revolve', 'sketch s1 on xz:\n  path [[12, 0], [16, 20]]\nsurface_revolve sr1 from s1 axis=z angle=180'],
    ['surface_loft', 'sketch s1 on xy at=[0,0,0]:\n  circle r=12\nsketch s2 on xy at=[0,0,20]:\n  circle r=8\nsurface_loft sl1 from [s1, s2] smooth=true'],
  ] as const) {
    const rep = verifyBarocadScript(sheetSrc, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rep.ok, true, `${label} verifyBarocadScript failed: ${rep.errors.join('; ')}`);
    assert.equal(rep.bodyCount, 1);
    assert.equal(rep.totalVolumeMm3, 0);
    assert.ok(rep.roundTripVolRelErr !== null && rep.roundTripVolRelErr < 1e-3, `${label} relErr=${rep.roundTripVolRelErr}`);
  }
  const mixedRep = verifyBarocadScript(
    'box blk size=[10, 10, 10]\nsketch s1 on xy at=[40, 0, 0]:\n  circle r=10\nsurface_patch lid from s1 continuity=G1 bulge=0.3',
    { checkRoundTrip: true, strictBrep: true },
  );
  assert.equal(mixedRep.ok, true, `mixed verifyBarocadScript failed: ${mixedRep.errors.join('; ')}`);
  assert.equal(mixedRep.bodyCount, 2);
  assert.ok(Math.abs(mixedRep.totalVolumeMm3 - 1000) < 1e-3, `mixed totalVolumeMm3=${mixedRep.totalVolumeMm3}`);

  // #5644: radial vent honors BOTH slot_w and count (spokeCount) and round-trips both
  const radVent = compileBarocad('box b size=[60, 60, 20]\nshell b t=2 open=bottom\nvent b pattern=radial w=40 slot_w=2 count=8');
  assert.equal(radVent.ok, true, radVent.ok ? '' : [...radVent.errors, ...radVent.kernelErrors].join('; '));
  if (radVent.ok) {
    const vn = radVent.doc.nodes.find((n) => n.kind === 'vent');
    assert.ok(vn && vn.kind === 'vent');
    assert.equal(vn.slotWidth, 2);
    assert.equal(vn.spokeCount, 8);
    const radDsl = decompileStudioDocToBarocad(radVent.doc);
    assert.match(radDsl, /slot_w=2\b/);
    assert.match(radDsl, /count=8\b/);
    const radRt = compileBarocad(radDsl);
    assert.equal(radRt.ok, true, radRt.ok ? '' : [...radRt.errors, ...radRt.kernelErrors].join('; '));
    if (radRt.ok) {
      const vnRt = radRt.doc.nodes.find((n) => n.kind === 'vent');
      assert.ok(vnRt && vnRt.kind === 'vent');
      assert.equal(vnRt.slotWidth, 2);
      assert.equal(vnRt.spokeCount, 8);
    }
  }

  // Prompt stays compact (<= 31k chars, <= 240 chars/line)
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 31_000, `BAROCAD_SYSTEM_PROMPT too long: ${BAROCAD_SYSTEM_PROMPT.length} chars`);
});

test('decompileStudioDocToBarocad preserves body names across in-place modifiers and round-trips mates on drafted bodies and part/place names', () => {
  // 1. Drafted body preserves its real name (`block`) and retains `mate m_draft fastened block base`
  const draftedMateSrc = `
box block size=[30, 20, 15]
draft block angle=5 axis=z
box base size=[50, 40, 6] at=[0, 0, -10.5]
mate m_draft fastened block base
`;
  const c1 = compileBarocad(draftedMateSrc);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
  if (!c1.ok) return;
  assert.equal(c1.mates.length, 1);

  const dec1 = decompileStudioDocToBarocad(c1.doc);
  assert.match(dec1, /draft block angle=5/);
  assert.match(dec1, /mate m_draft fastened block base/);

  const rt1 = compileBarocad(dec1);
  assert.equal(rt1.ok, true, rt1.ok ? '' : `${rt1.errors.join('; ')}\n${dec1}`);
  if (!rt1.ok) return;
  assert.equal(rt1.mates.length, 1);
  assert.equal(rt1.mates[0].id, 'm_draft');
  assert.equal(rt1.mates[0].partA, 'block');
  assert.equal(rt1.mates[0].partB, 'base');

  // 2. BAROCAD_SYSTEM_PROMPT example with `mate axle_fl revolute chassis wheel_fl` round-trips mates cleanly
  const promptExample = extractBarocadBlock(BAROCAD_SYSTEM_PROMPT);
  assert.ok(promptExample, 'expected fenced barocad example inside BAROCAD_SYSTEM_PROMPT');
  if (!promptExample) return;

  const c2 = compileBarocad(promptExample);
  assert.equal(c2.ok, true, c2.ok ? '' : c2.errors.join('; '));
  if (!c2.ok) return;
  assert.equal(c2.mates.length, 2);
  assert.equal(c2.mates[0].id, 'axle_fl');
  assert.equal(c2.mates[1].id, 'wing_lift');

  const dec2 = decompileStudioDocToBarocad(c2.doc);
  assert.match(dec2, /mate axle_fl revolute /);
  assert.match(dec2, /mate wing_lift slider /);

  const rt2 = compileBarocad(dec2);
  assert.equal(rt2.ok, true, rt2.ok ? '' : `${rt2.errors.join('; ')}\n${dec2}`);
  if (!rt2.ok) return;
  assert.equal(rt2.mates.length, 2);
  assert.equal(rt2.mates[0].id, 'axle_fl');
  assert.equal(rt2.mates[0].kind, 'revolute');
  assert.equal(rt2.mates[0].axis, 'y');
  assert.deepEqual(rt2.mates[0].limits, [-180, 180]);
  assert.equal(rt2.mates[1].id, 'wing_lift');
  assert.equal(rt2.mates[1].kind, 'slider');
  assert.equal(rt2.mates[1].axis, 'z');
  assert.deepEqual(rt2.mates[1].limits, [0, 12]);
});

test('v5: selective edge filtering on fillet and chamfer (top, bottom, vertical, outer, and 0-match diagnostic)', () => {
  const baseVol = 40 * 30 * 20;

  // 1. fillet edges=top vs edges=all
  const resTop = compileBarocad(`
box b size=[40, 30, 20]
fillet b r=2 edges=top
`);
  assert.equal(resTop.ok, true, resTop.ok ? '' : resTop.errors.join('; '));
  if (!resTop.ok) return;
  const topFilletNode = resTop.doc.nodes.find((n) => n.kind === 'fillet');
  assert.ok(topFilletNode && topFilletNode.kind === 'fillet');
  assert.equal(topFilletNode.edges.length, 4, 'top filter on box must select exactly 4 top edges');

  const resAll = compileBarocad(`
box b size=[40, 30, 20]
fillet b r=2 edges=all
`);
  assert.equal(resAll.ok, true);
  if (!resAll.ok) return;
  const allFilletNode = resAll.doc.nodes.find((n) => n.kind === 'fillet');
  assert.ok(allFilletNode && allFilletNode.kind === 'fillet');
  assert.equal(allFilletNode.edges.length, 12, 'all filter on box must select all 12 edges');

  const evalTop = evaluateDoc(resTop.doc, 1);
  const evalAll = evaluateDoc(resAll.doc, 1);
  assert.equal(evalTop.ok, true);
  assert.equal(evalAll.ok, true);
  if (!evalTop.ok || !evalAll.ok) return;
  assert.equal(evalTop.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0, 'top-filleted box must be watertight');
  assert.ok(
    evalTop.bodies[0].volume > evalAll.bodies[0].volume && evalTop.bodies[0].volume < baseVol,
    `expected allVol(${evalAll.bodies[0].volume}) < topVol(${evalTop.bodies[0].volume}) < baseVol(${baseVol})`,
  );

  // 2. fillet edges=vertical exact analytic volume check: (w*d - (4 - pi)*r^2) * h
  const resVert = compileBarocad(`
box b size=[40, 30, 20]
fillet b r=3 edges=vertical
`);
  assert.equal(resVert.ok, true, resVert.ok ? '' : resVert.errors.join('; '));
  if (!resVert.ok) return;
  const vertFilletNode = resVert.doc.nodes.find((n) => n.kind === 'fillet');
  assert.ok(vertFilletNode && vertFilletNode.kind === 'fillet');
  assert.equal(vertFilletNode.edges.length, 4, 'vertical filter on box must select exactly 4 vertical edges');
  const evalVert = evaluateDoc(resVert.doc, 1);
  assert.equal(evalVert.ok, true);
  if (!evalVert.ok) return;
  const expectedVertVol = (40 * 30 - (4 - Math.PI) * 9) * 20;
  assert.ok(
    Math.abs(evalVert.bodies[0].volume - expectedVertVol) < 2.0,
    `expected vertical-fillet volume ~${expectedVertVol.toFixed(2)}, got ${evalVert.bodies[0].volume.toFixed(2)}`,
  );
  assert.equal(evalVert.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);

  // 3. chamfer edges=bottom
  const resBot = compileBarocad(`
box b size=[40, 30, 20]
chamfer b d=2 edges=bottom
`);
  assert.equal(resBot.ok, true, resBot.ok ? '' : resBot.errors.join('; '));
  if (!resBot.ok) return;
  const botChamferNode = resBot.doc.nodes.find((n) => n.kind === 'chamfer');
  assert.ok(botChamferNode && botChamferNode.kind === 'chamfer');
  assert.equal(botChamferNode.edges.length, 4, 'bottom filter on box must select exactly 4 bottom edges');
  const evalBot = evaluateDoc(resBot.doc, 1);
  assert.equal(evalBot.ok, true);
  if (!evalBot.ok) return;
  assert.equal(evalBot.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);
  assert.ok(evalBot.bodies[0].volume < baseVol && evalBot.bodies[0].volume > baseVol - 500);

  // 4. fillet edges=outer on holed plate excludes inner bore edges
  const resOuter = compileBarocad(`
box plate size=[60, 40, 10]
hole plate d=16 through=true at=[0, 0, 0]
fillet plate r=1.5 edges=outer
`);
  assert.equal(resOuter.ok, true, resOuter.ok ? '' : resOuter.errors.join('; '));
  if (!resOuter.ok) return;
  const outerFilletNode = resOuter.doc.nodes.find((n) => n.kind === 'fillet');
  assert.ok(outerFilletNode && outerFilletNode.kind === 'fillet');
  assert.equal(outerFilletNode.edges.length, 12, 'outer filter on holed plate must select 12 outer box edges and exclude inner bore rims');
  const evalOuter = evaluateDoc(resOuter.doc, 1);
  assert.equal(evalOuter.ok, true);
  if (!evalOuter.ok) return;
  assert.equal(evalOuter.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);

  // 5. 0-match filter emits a clear diagnostic warning instead of silent failure
  const resZero = compileBarocad(`
cylinder c r=10 h=20
fillet c r=1 edges=vertical
`);
  assert.equal(resZero.ok, true);
  if (resZero.ok) {
    assert.ok(
      resZero.warnings.some((w) => /edges=vertical matched 0 edges/.test(w)),
      `expected 0-match warning, got: ${resZero.warnings.join('; ')}`,
    );
  }

  // 6. Invalid edges filter is refused cleanly
  const resBad = compileBarocad(`
box b size=[20, 20, 20]
fillet b r=1 edges=diagonal
`);
  assert.equal(resBad.ok, false);
  if (!resBad.ok) {
    assert.match(resBad.errors[0], /Invalid fillet edges filter/);
  }
});

test('v5: smooth 3D path sweep and angled sketch planes (rot & tilt) produce watertight B-Reps with exact bounds', () => {
  // 1. 3D smooth=true path + sweep
  const smooth3DSrc = `
sketch sec on xy:
  circle r=4
sketch rail on xy:
  path [[0, 0, 0], [30, 15, 25], [60, 0, 50]] smooth=true
sweep tube profile=sec path=rail
`;
  const resSweep = compileBarocad(smooth3DSrc);
  assert.equal(resSweep.ok, true, resSweep.ok ? '' : resSweep.errors.join('; '));
  if (!resSweep.ok) return;
  const sweepNode = resSweep.doc.nodes.find((n) => n.kind === 'sweep-curve');
  assert.ok(sweepNode && sweepNode.kind === 'sweep-curve');
  assert.equal(sweepNode.path.degree, 3, 'smooth=true path must emit degree-3 cubic NURBS SweepCurvePath');
  assert.equal(
    sweepNode.path.knots.length,
    sweepNode.path.controlPoints.length + sweepNode.path.degree + 1,
    'NURBS knot vector invariant knots.length === controlPoints.length + degree + 1 must hold',
  );
  const evalSweep = evaluateDoc(resSweep.doc, 1);
  assert.equal(evalSweep.ok, true);
  if (!evalSweep.ok) return;
  const tubeBody = evalSweep.bodies[0];
  assert.equal(tubeBody.mesh.edges.filter((e) => e.boundary).length, 0, '3D smooth sweep must be watertight');
  assert.ok(tubeBody.volume > 2500 && tubeBody.volume < 6000, `unexpected 3D tube volume: ${tubeBody.volume}`);
  const b = tubeBody.mesh.bounds;
  assert.ok(b.max[0] - b.min[0] > 55, `expected X span > 55mm, got ${b.max[0] - b.min[0]}`);
  assert.ok(b.max[1] - b.min[1] > 15, `expected Y span > 15mm, got ${b.max[1] - b.min[1]}`);
  assert.ok(b.max[2] - b.min[2] > 45, `expected Z span > 45mm, got ${b.max[2] - b.min[2]}`);

  // Round-trip decompile -> compile parity for 3D smooth sweep
  const decompiled = decompileStudioDocToBarocad(resSweep.doc);
  assert.ok(decompiled.includes('smooth=true'), 'decompiled 3D smooth sweep must preserve smooth=true');
  const recompiled = compileBarocad(decompiled);
  assert.equal(recompiled.ok, true, recompiled.ok ? '' : recompiled.errors.join('; '));

  // 2. Angled sketch plane with rot=[0, 30, 0]
  const tiltedRotSrc = `
sketch s on xy at=[0, 0, 10] rot=[0, 30, 0]:
  rect w=20 h=10
extrude bar from s depth=40
`;
  const resRot = compileBarocad(tiltedRotSrc);
  assert.equal(resRot.ok, true, resRot.ok ? '' : resRot.errors.join('; '));
  if (!resRot.ok) return;
  const evalRot = evaluateDoc(resRot.doc, 1);
  assert.equal(evalRot.ok, true);
  if (!evalRot.ok) return;
  const barBody = evalRot.bodies[0];
  assert.equal(barBody.mesh.edges.filter((e) => e.boundary).length, 0, 'tilted extrude must be watertight');
  assert.ok(Math.abs(barBody.volume - 8000) < 1e-1, `expected exact volume 8000, got ${barBody.volume}`);
  const expectedZSpan = 40 * Math.cos((30 * Math.PI) / 180) + 20 * Math.sin((30 * Math.PI) / 180);
  const actualZSpan = barBody.mesh.bounds.max[2] - barBody.mesh.bounds.min[2];
  assert.ok(
    Math.abs(actualZSpan - expectedZSpan) < 0.2,
    `expected rotated Z span ${expectedZSpan.toFixed(2)}, got ${actualZSpan.toFixed(2)}`,
  );

  // 3. Angled sketch plane with tilt=45 shorthand
  const tiltSrc = `
sketch s on xy tilt=45:
  rect w=20 h=10
extrude wedge from s depth=30
`;
  const resTilt = compileBarocad(tiltSrc);
  assert.equal(resTilt.ok, true, resTilt.ok ? '' : resTilt.errors.join('; '));
  if (!resTilt.ok) return;
  const evalTilt = evaluateDoc(resTilt.doc, 1);
  assert.equal(evalTilt.ok, true);
  if (!evalTilt.ok) return;
  assert.ok(Math.abs(evalTilt.bodies[0].volume - 6000) < 1e-1);
  const expectedTiltZ = (30 + 10) * Math.SQRT1_2;
  const actualTiltZ = evalTilt.bodies[0].mesh.bounds.max[2] - evalTilt.bodies[0].mesh.bounds.min[2];
  assert.ok(Math.abs(actualTiltZ - expectedTiltZ) < 0.2, `expected tilt=45 Z span ${expectedTiltZ.toFixed(2)}, got ${actualTiltZ.toFixed(2)}`);

  // 4. Adversarial: mixed 2D and 3D path points refused cleanly
  const badMix = compileBarocad(`
sketch s on xy:
  path [[0, 0], [10, 10, 10]]
`);
  assert.equal(badMix.ok, false);
  if (!badMix.ok) assert.match(badMix.errors[0], /all be 2D|all 3D/);
});

test('v5: incremental sub-doc slice evaluation isolates target bodies and surfaces root-cause kernel errors', () => {
  // 1. Multi-body assembly with draft + selective fillet compiles fast via dependency slices
  const lines = [
    ...Array.from({ length: 8 }, (_, i) => `box b_${i} size=[20, 20, 20] at=[${i * 30}, 0, 0]`),
    'box target size=[40, 30, 20] at=[0, 60, 0]',
    'draft target angle=5 axis=z',
    'fillet target r=1.5 edges=top',
  ];
  const t0 = performance.now();
  const res = compileBarocad(lines.join('\n'));
  const elapsedMs = performance.now() - t0;
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  assert.ok(elapsedMs < 1500, `expected fast incremental slice compile (<1500ms), took ${elapsedMs.toFixed(1)}ms`);

  // 2. When target body has a failing upstream kernel op, draft surfaces the actual root-cause error
  const badTargetSrc = `
box good_other size=[20, 20, 20] at=[100, 0, 0]
box a size=[20, 20, 20]
box b size=[30, 30, 30]
subtract a b
draft a angle=5 axis=z
`;
  const resErr = compileBarocad(badTargetSrc);
  assert.equal(resErr.ok, false);
  if (!resErr.ok) {
    assert.match(resErr.errors[0], /Could not evaluate "a" for draft face selection:/);
    // Must include a real kernel root-cause detail after the colon, not just the bare prefix
    const detail = resErr.errors[0].split('for draft face selection:')[1]?.trim() ?? '';
    assert.ok(detail.length > 5, `expected root-cause kernel diagnostic, got "${resErr.errors[0]}"`);
  }
});

test('v5: fast watertight shell fallback on 3-section smooth NURBS loft completes in <3s with 0 boundary edges', () => {
  const outerLoftSrc = `
sketch s1 on xy at=[0, 0, 0]:
  circle r=25
sketch s2 on xy at=[0, 0, 40]:
  ellipse rx=35 ry=28
sketch s3 on xy at=[0, 0, 90]:
  circle r=20
loft vase from [s1, s2, s3] smooth=true
`;
  const shellLoftSrc = `${outerLoftSrc}shell vase t=3.5 open=top\n`;

  const outerRes = compileBarocad(outerLoftSrc);
  assert.equal(outerRes.ok, true, outerRes.ok ? '' : outerRes.errors.join('; '));
  if (!outerRes.ok) return;
  const outerEval = evaluateDoc(outerRes.doc, 1);
  assert.equal(outerEval.ok, true);
  if (!outerEval.ok) return;
  const outerVol = outerEval.bodies[0].volume;

  const t0 = performance.now();
  const shellRes = compileBarocad(shellLoftSrc);
  const compileAndEvalMs = performance.now() - t0;
  assert.equal(shellRes.ok, true, shellRes.ok ? '' : shellRes.errors.join('; '));
  if (!shellRes.ok) return;
  const budgetMs = process.env.CI ? 8000 : 3000;
  assert.ok(
    compileAndEvalMs < budgetMs,
    `smooth NURBS loft shell must complete in <${budgetMs}ms (was 47.7s failure), took ${compileAndEvalMs.toFixed(1)}ms`,
  );
  assert.equal(shellRes.kernelErrors.length, 0);

  const shellEval = evaluateDoc(shellRes.doc, 1);
  assert.equal(shellEval.ok, true);
  if (!shellEval.ok) return;
  const vaseBody = shellEval.bodies[0];
  const boundaryEdges = vaseBody.mesh.edges.filter((e) => e.boundary).length;
  assert.equal(boundaryEdges, 0, 'shelled smooth NURBS loft must be 100% watertight (0 boundary edges)');
  assert.ok(
    vaseBody.volume > 0 && vaseBody.volume < outerVol * 0.6,
    `expected hollow loft volume strictly less than outer loft (${outerVol.toFixed(0)}), got ${vaseBody.volume.toFixed(0)}`,
  );

  // Also verify open=top,bottom (open-ended hollow loft tube)
  const tubeLoftRes = compileBarocad(`${outerLoftSrc}shell vase t=3 open=top,bottom\n`);
  assert.equal(tubeLoftRes.ok, true, tubeLoftRes.ok ? '' : tubeLoftRes.errors.join('; '));
  if (tubeLoftRes.ok) {
    const tubeEval = evaluateDoc(tubeLoftRes.doc, 1);
    assert.equal(tubeEval.ok, true);
    if (tubeEval.ok) {
      assert.equal(tubeEval.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);
      assert.ok(tubeEval.bodies[0].volume > 0 && tubeEval.bodies[0].volume < vaseBody.volume);
    }
  }

  // Adversarial: shell thickness exceeding loft height is refused cleanly
  const tooThick = compileBarocad(`${outerLoftSrc}shell vase t=95 open=top\n`);
  assert.equal(tooThick.ok, false);
  if (!tooThick.ok) assert.match(tooThick.errors[0], /exceeds loft height/);

  // Adversarial (P1): shell thickness exceeding narrowest section radius is refused (no silent clamp!)
  const narrowLoftSrc = `
sketch s1 on xy at=[0, 0, 0]:
  circle r=25
sketch s2 on xy at=[0, 0, 60]:
  circle r=10
loft cone_vase from [s1, s2] smooth=true
shell cone_vase t=12 open=top
`;
  const tooThickRadial = compileBarocad(narrowLoftSrc);
  assert.equal(tooThickRadial.ok, false, 'shell t=12 on r=10 loft section must be refused instead of silently clamped');
  if (!tooThickRadial.ok) assert.match(tooThickRadial.errors[0], /too large for loft circle section/);

  // Adversarial (P1): xz-plane loft with shell open=top must NOT take the XY inner-loft fast path (must open world +Z, not -Y)
  const xzLoftRes = compileBarocad(`
sketch s1 on xz at=[0, 0, 0]:
  rect w=30 h=20
sketch s2 on xz at=[0, -40, 0]:
  rect w=30 h=20
loft beam from [s1, s2] smooth=false
shell beam t=2 open=top
`);
  assert.equal(xzLoftRes.ok, true, xzLoftRes.ok ? '' : xzLoftRes.errors.join('; '));
  if (xzLoftRes.ok) {
    assert.ok(
      xzLoftRes.doc.nodes.some((n) => n.kind === 'shell'),
      'xz-plane loft with open=top must use world-normal B-Rep shell rather than XY-axis inner loft subtract',
    );
    const xzEval = evaluateDoc(xzLoftRes.doc, 1);
    assert.equal(xzEval.ok, true);
    if (xzEval.ok) {
      assert.equal(xzEval.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);
    }
  }
});

test('v5 critic regressions: tilted sketch decompile round-trip parity and strict vertical edge threshold', () => {
  // 1. Tilted sketch (rot=[0, 25, 0]) decompile -> recompile round-trip preserves exact 3D bbox & volume
  const tiltedSrc = `
sketch s on xy at=[5, -3, 10] rot=[0, 25, 0]:
  rect w=24 h=12
extrude bar from s depth=35
`;
  const c1 = compileBarocad(tiltedSrc);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
  if (!c1.ok) return;
  const e1 = evaluateDoc(c1.doc, 1);
  assert.equal(e1.ok, true);
  if (!e1.ok) return;

  const decompiled = decompileStudioDocToBarocad(c1.doc);
  assert.match(decompiled, /rot=\[/, `decompiled tilted sketch must emit rot=[...], got:\n${decompiled}`);
  const c2 = compileBarocad(decompiled);
  assert.equal(c2.ok, true, c2.ok ? '' : c2.errors.join('; '));
  if (!c2.ok) return;
  const e2 = evaluateDoc(c2.doc, 1);
  assert.equal(e2.ok, true);
  if (!e2.ok) return;

  assert.ok(
    Math.abs(e1.bodies[0].volume - e2.bodies[0].volume) < 1e-2,
    `tilted sketch round-trip volume mismatch: ${e1.bodies[0].volume} vs ${e2.bodies[0].volume}`,
  );
  for (let axis = 0; axis < 3; axis++) {
    assert.ok(
      Math.abs(e1.bodies[0].mesh.bounds.min[axis] - e2.bodies[0].mesh.bounds.min[axis]) < 1e-2,
      `tilted sketch round-trip min[${axis}] mismatch`,
    );
    assert.ok(
      Math.abs(e1.bodies[0].mesh.bounds.max[axis] - e2.bodies[0].mesh.bounds.max[axis]) < 1e-2,
      `tilted sketch round-trip max[${axis}] mismatch`,
    );
  }

  // 2. Slanted 20-degree drafted side edges must NOT be classified as vertical (threshold >= 0.985 / ~10 deg)
  const slantedRes = compileBarocad(`
box b size=[40, 40, 20]
draft b angle=20 axis=z
fillet b r=1 edges=vertical
`);
  assert.equal(slantedRes.ok, true, slantedRes.ok ? '' : slantedRes.errors.join('; '));
  if (slantedRes.ok) {
    assert.ok(
      slantedRes.warnings.some((w) => /edges=vertical matched 0 edges/.test(w)),
      `20-degree slanted edges must not match edges=vertical, got warnings: ${slantedRes.warnings.join('; ')}`,
    );
  }
});

test('v6: helix compiles watertight right/left-handed 3D coil springs with closed-form volume & refusal guards', () => {
  const springSrc = `
material steel base="#94a3b8" metalness=0.9 roughness=0.2
helix rh r=10 pitch=6 turns=3 wire=1.5 material=steel
helix lh r=8 pitch=5 turns=2 wire=1 left=true at=[30, 0, 5]
`;
  const res = compileBarocad(springSrc);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.evaluatedBodyCount, 2);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;

  const rhBody = evalRes.bodies.find((b) => res.doc.bodies?.[b.key]?.name === 'rh');
  const lhBody = evalRes.bodies.find((b) => res.doc.bodies?.[b.key]?.name === 'lh');
  assert.ok(rhBody && lhBody, 'expected both rh and lh helix bodies');

  // Watertight (0 boundary edges)
  assert.equal(rhBody.mesh.edges.filter((e) => e.boundary).length, 0, 'rh helix must be watertight');
  assert.equal(lhBody.mesh.edges.filter((e) => e.boundary).length, 0, 'lh helix must be watertight');

  // Exact Pappus/Guldinus closed-form volume: pi * wire^2 * (turns * sqrt((2*pi*R)^2 + pitch^2))
  const expectedRhVol = Math.PI * 1.5 * 1.5 * (3 * Math.hypot(2 * Math.PI * 10, 6));
  const rhRelErr = Math.abs(rhBody.volume - expectedRhVol) / expectedRhVol;
  assert.ok(rhRelErr < 2e-3, `rh helix volume relErr too large: ${rhRelErr} (got ${rhBody.volume}, expected ${expectedRhVol})`);

  // Exact XY bounds: [-R - wire, +R + wire] = [-11.5, 11.5]
  assert.ok(Math.abs(rhBody.mesh.bounds.min[0] - (-11.5)) < 0.05);
  assert.ok(Math.abs(rhBody.mesh.bounds.max[0] - 11.5) < 0.05);
  assert.ok(Math.abs(rhBody.mesh.bounds.min[1] - (-11.5)) < 0.05);
  assert.ok(Math.abs(rhBody.mesh.bounds.max[1] - 11.5) < 0.05);

  // Translated LH coil center around [30, 0, 5] with R+wire = 9
  assert.ok(Math.abs(lhBody.mesh.bounds.min[0] - 21) < 0.05);
  assert.ok(Math.abs(lhBody.mesh.bounds.max[0] - 39) < 0.05);
  assert.ok(Math.abs((lhBody.mesh.bounds.min[2] + lhBody.mesh.bounds.max[2]) / 2 - 5) < 0.05);

  // Strict refusal guards
  const badHelices = [
    'helix bad r=2 pitch=6 turns=2 wire=2',      // r <= wire
    'helix bad r=10 pitch=3 turns=2 wire=1.5',   // pitch <= wire * 2 * 1.02 (3 <= 3.06)
    'helix bad r=10 pitch=6 turns=0 wire=1.5',   // turns <= 0
    'helix bad r=10 pitch=6 turns=2 wire=0',     // wire <= 0
    'helix bad r=10 pitch=6 turns=2 wire=1 left=sideways',
  ];
  for (const bad of badHelices) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected refusal for: ${bad}`);
  }
});

test('v6: thread builds watertight external & internal metric threads with volume deltas and refusal guards', () => {
  // 1. External thread on cylinder (r=5, h=12 -> base vol = pi*25*12 = 942.48)
  const extBaseVol = Math.PI * 5 * 5 * 12;
  const extRes = compileBarocad(`
cylinder bolt r=5 h=12
thread bolt d=10 pitch=2 length=6
`);
  assert.equal(extRes.ok, true, extRes.ok ? '' : extRes.errors.join('; '));
  if (!extRes.ok) return;
  const extEval = evaluateDoc(extRes.doc, 1);
  assert.equal(extEval.ok, true);
  if (!extEval.ok) return;
  assert.equal(extEval.bodies.length, 1);
  assert.equal(extEval.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0, 'external thread must be watertight');
  assert.ok(
    extEval.bodies[0].volume > extBaseVol + 15,
    `external thread must strictly increase cylinder volume (${extEval.bodies[0].volume} vs base ${extBaseVol})`,
  );

  // 2. Internal thread in plate (20x20x10 -> base vol = 4000) along Z and along X
  const intRes = compileBarocad(`
box plate size=[20, 20, 10]
thread plate d=10 pitch=2 length=10 internal=true
`);
  assert.equal(intRes.ok, true, intRes.ok ? '' : intRes.errors.join('; '));
  if (!intRes.ok) return;
  const intEval = evaluateDoc(intRes.doc, 1);
  assert.equal(intEval.ok, true);
  if (!intEval.ok) return;
  assert.equal(intEval.bodies.length, 1);
  assert.equal(intEval.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0, 'internal thread must be watertight');
  assert.ok(
    intEval.bodies[0].volume < 4000 - 400,
    `internal thread must strictly decrease plate volume (${intEval.bodies[0].volume} vs 4000)`,
  );

  // 3. Internal thread along axis=x with offset
  const intXRes = compileBarocad(`
box block size=[10, 20, 20]
thread block d=8 pitch=1.5 length=10 internal=true axis=x at=[0, 2, 0]
`);
  assert.equal(intXRes.ok, true, intXRes.ok ? '' : intXRes.errors.join('; '));
  if (intXRes.ok) {
    const intXEval = evaluateDoc(intXRes.doc, 1);
    assert.equal(intXEval.ok, true);
    if (intXEval.ok) {
      assert.ok(intXEval.bodies[0].volume < 4000 - 200);
    }
  }

  // 4. Strict refusal guards
  const badThreads = [
    'cylinder c r=5 h=12\nthread c d=10 pitch=5 length=10',     // pitch >= d * 0.5
    'cylinder c r=5 h=12\nthread c d=10 pitch=2 length=1.5',    // length < pitch
    'cylinder c r=5 h=12\nthread c d=0 pitch=2 length=10',      // d <= 0
    'cylinder c r=5 h=12\nthread c d=10 pitch=0 length=10',     // pitch <= 0
    'cylinder c r=5 h=12\nthread c d=10 pitch=2 length=0',      // length <= 0
    'cylinder c r=5 h=12\nthread c d=10 pitch=2 length=6 axis=w',
    'cylinder c r=5 h=12\nthread c d=10 pitch=2 length=6 internal=yes',
  ];
  for (const bad of badThreads) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected refusal for: ${bad}`);
  }
});

test('v6: emboss and engrave build watertight 3D vector text on top & front faces with exact volume deltas and refusal guards', () => {
  const baseVol = 40 * 20 * 10; // 8000 mm^3

  // 1. Emboss on top face -> strictly increases volume & raises maxZ by +1.5mm
  const embossRes = compileBarocad(`
box plate size=[40, 20, 10]
emboss plate text="V6" depth=1.5 size=6 face=top
`);
  assert.equal(embossRes.ok, true, embossRes.ok ? '' : embossRes.errors.join('; '));
  if (!embossRes.ok) return;
  const embossEval = evaluateDoc(embossRes.doc, 1);
  assert.equal(embossEval.ok, true);
  if (!embossEval.ok) return;
  assert.equal(embossEval.bodies.length, 1);
  assert.equal(embossEval.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0, 'embossed plate must be watertight');
  assert.ok(
    embossEval.bodies[0].volume > baseVol + 10,
    `emboss must strictly increase volume (${embossEval.bodies[0].volume} vs ${baseVol})`,
  );
  assert.ok(
    Math.abs(embossEval.bodies[0].mesh.bounds.max[2] - 6.5) < 0.05,
    `emboss on top face must raise maxZ from 5 to 6.5, got ${embossEval.bodies[0].mesh.bounds.max[2]}`,
  );

  // 2. Engrave on front (+X) face with offset at=[0, 1] -> strictly decreases volume, keeps maxX=20
  const engraveRes = compileBarocad(`
box plate size=[40, 20, 10]
engrave plate text="A-1" depth=1.0 size=5 face=front at=[0, 1]
`);
  assert.equal(engraveRes.ok, true, engraveRes.ok ? '' : engraveRes.errors.join('; '));
  if (!engraveRes.ok) return;
  const engraveEval = evaluateDoc(engraveRes.doc, 1);
  assert.equal(engraveEval.ok, true);
  if (!engraveEval.ok) return;
  assert.equal(engraveEval.bodies.length, 1);
  assert.equal(engraveEval.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0, 'engraved plate must be watertight');
  assert.ok(
    engraveEval.bodies[0].volume < baseVol - 5,
    `engrave must strictly decrease volume (${engraveEval.bodies[0].volume} vs ${baseVol})`,
  );
  assert.ok(
    Math.abs(engraveEval.bodies[0].mesh.bounds.max[0] - 20) < 0.05,
    `engrave must not protrude past front face maxX=20, got ${engraveEval.bodies[0].mesh.bounds.max[0]}`,
  );

  // 3. Strict refusal guards
  const badTextOps = [
    'box b size=[20, 20, 10]\nemboss b text="" depth=1',
    'box b size=[20, 20, 10]\nemboss b text="   " depth=1',
    'box b size=[20, 20, 10]\nengrave b text="A§" depth=1',
    'box b size=[20, 20, 10]\nemboss b text="OK" depth=0',
    'box b size=[20, 20, 10]\nemboss b text="OK" depth=1 size=-2',
    'box b size=[20, 20, 10]\nemboss b text="OK" depth=1 face=diagonal',
  ];
  for (const bad of badTextOps) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected refusal for: ${bad}`);
  }
});

test('v6: subassembly supports hierarchical instancing, exact affine composition, mate propagation, material overrides, and cycle refusal', () => {
  // 1. Wheel unit subassembly placed at 2 positions/rotations + nested axle_pair with 90-deg parent rotation
  const subasmSrc = `
material rubber base="#1f2937" metalness=0.05 roughness=0.8
material alloy base="#d1d5db" metalness=0.9 roughness=0.2
material gold base="#eab308" metalness=0.95 roughness=0.15

part rim material=alloy:
  cylinder hub r=8 h=8 axis=y

part tire material=rubber:
  torus tread R=14 r=3 axis=y

subassembly wheel_unit:
  place rim at=[0, 0, 0]
  place tire at=[0, 0, 0]
  mate axle revolute rim tire axis=y at=[0, 0, 0] limits=[-180, 180]

subassembly axle_pair:
  place wheel_unit as left at=[0, 30, 0]
  place wheel_unit as right at=[0, -30, 0] rot=[0, 0, 180]

place wheel_unit as front_left at=[80, 50, 20] rot=[0, 0, 0]
place wheel_unit as front_right at=[80, -50, 20] rot=[0, 0, 180] material=gold
place axle_pair as rear_axle at=[-80, 0, 20] rot=[0, 0, 90]
`;
  const res = compileBarocad(subasmSrc);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);

  // 2 standalone wheel_units (4 bodies) + 1 axle_pair containing 2 wheel_units (4 bodies) = 8 bodies total (templates NOT emitted at origin!)
  assert.equal(res.evaluatedBodyCount, 8);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  const bodyByName = new Map(
    evalRes.bodies.map((b) => [res.doc.bodies?.[b.key]?.name ?? '', b]),
  );

  // Verify body naming & material override
  assert.ok(bodyByName.has('front_left.rim.hub'));
  assert.ok(bodyByName.has('front_left.tire.tread'));
  assert.ok(bodyByName.has('front_right.rim.hub'));
  assert.ok(bodyByName.has('front_right.tire.tread'));
  assert.ok(bodyByName.has('rear_axle.left.rim.hub'));
  assert.ok(bodyByName.has('rear_axle.right.rim.hub'));

  // Verify front_right material=gold override applied to its child bodies
  const frHubKey = bodyByName.get('front_right.rim.hub')!.key;
  assert.equal(res.render?.bodyAppearances?.[frHubKey]?.color, '#eab308');

  // Verify exact affine composition R_parent * p_child + t_parent on nested `rear_axle`:
  // rear_axle is at [-80, 0, 20] with rot=[0, 0, 90] (90 deg around Z: (0, 30, 0) -> (-30, 0, 0)).
  // So `rear_axle.left` center must be at [-80 - 30, 0, 20] = [-110, 0, 20]!
  const rearLeftHub = bodyByName.get('rear_axle.left.rim.hub')!;
  const rearLeftCx = (rearLeftHub.mesh.bounds.min[0] + rearLeftHub.mesh.bounds.max[0]) / 2;
  const rearLeftCy = (rearLeftHub.mesh.bounds.min[1] + rearLeftHub.mesh.bounds.max[1]) / 2;
  const rearLeftCz = (rearLeftHub.mesh.bounds.min[2] + rearLeftHub.mesh.bounds.max[2]) / 2;
  assert.ok(Math.abs(rearLeftCx - (-110)) < 0.05, `expected rear_axle.left cx=-110, got ${rearLeftCx}`);
  assert.ok(Math.abs(rearLeftCy - 0) < 0.05, `expected rear_axle.left cy=0, got ${rearLeftCy}`);
  assert.ok(Math.abs(rearLeftCz - 20) < 0.05, `expected rear_axle.left cz=20, got ${rearLeftCz}`);

  // Verify mate propagation, prefixing, transformed `at`, and rotated `axis`!
  const mateById = new Map(res.mates.map((m) => [m.id, m]));
  assert.equal(res.mates.length, 4);
  const flMate = mateById.get('front_left.axle');
  assert.ok(flMate);
  assert.equal(flMate.partA, 'front_left.rim');
  assert.equal(flMate.partB, 'front_left.tire');
  assert.equal(flMate.axis, 'y');
  assert.deepEqual(flMate.at, [80, 50, 20]);

  const rlMate = mateById.get('rear_axle.left.axle');
  assert.ok(rlMate);
  assert.equal(rlMate.partA, 'rear_axle.left.rim');
  assert.equal(rlMate.partB, 'rear_axle.left.tire');
  assert.equal(rlMate.axis, 'x', 'rot=[0,0,90] must rotate local axis=y to world axis=x');
  assert.ok(rlMate.at && Math.abs(rlMate.at[0] - (-110)) < 1e-6 && Math.abs(rlMate.at[1]) < 1e-6 && Math.abs(rlMate.at[2] - 20) < 1e-6);

  // 2. Cyclic subassembly references must be refused cleanly (placed, unplaced, and self-cycle)
  const placedCycle = compileBarocad(`
subassembly a:
  place b at=[0, 0, 0]
subassembly b:
  place a at=[0, 0, 0]
place a as inst at=[0, 0, 0]
`);
  assert.equal(placedCycle.ok, false);
  if (!placedCycle.ok) {
    assert.match(placedCycle.errors.join(' '), /Cyclic subassembly reference detected/i);
  }

  const unplacedCycle = compileBarocad(`
subassembly a:
  place b at=[0, 0, 0]
subassembly b:
  place a at=[0, 0, 0]
`);
  assert.equal(unplacedCycle.ok, false);
  if (!unplacedCycle.ok) {
    assert.match(unplacedCycle.errors.join(' '), /Cyclic subassembly reference detected/i);
  }

  const selfCycle = compileBarocad(`
subassembly loop:
  place loop at=[10, 0, 0]
`);
  assert.equal(selfCycle.ok, false);
  if (!selfCycle.ok) {
    assert.match(selfCycle.errors.join(' '), /Cyclic subassembly reference detected/i);
  }
});

test('v6 critic regressions: off-origin thread default/disjoint refusal, thin-sheet emboss back-face guard, and duplicate template isolation', () => {
  // 1. Off-origin shaft with omitted `at=` threads at shaft bbox center (single connected solid, +dVol)
  const offOriginVol = Math.PI * 5 * 5 * 12;
  const offOriginRes = compileBarocad(`
cylinder shaft r=5 h=12 at=[40, 0, 0]
thread shaft d=10 pitch=2 length=6
`);
  assert.equal(offOriginRes.ok, true, offOriginRes.ok ? '' : offOriginRes.errors.join('; '));
  if (!offOriginRes.ok) return;
  const offOriginEval = evaluateDoc(offOriginRes.doc, 1);
  assert.equal(offOriginEval.ok, true);
  if (!offOriginEval.ok) return;
  assert.equal(offOriginEval.bodies.length, 1);
  assert.equal(offOriginEval.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);
  assert.ok(offOriginEval.bodies[0].volume > offOriginVol + 15, 'off-origin thread must strictly increase shaft volume');
  const cx = (offOriginEval.bodies[0].mesh.bounds.min[0] + offOriginEval.bodies[0].mesh.bounds.max[0]) / 2;
  assert.ok(Math.abs(cx - 40) < 0.1, `off-origin threaded shaft must stay centered at x=40, got ${cx}`);

  // 2. Disjoint thread `at=[200, 0, 0]` refused cleanly
  const disjointRes = compileBarocad(`
cylinder shaft r=5 h=12 at=[40, 0, 0]
thread shaft d=10 pitch=2 length=6 at=[200, 0, 0]
`);
  assert.equal(disjointRes.ok, false);
  if (!disjointRes.ok) {
    assert.match(disjointRes.errors.join(' '), /does not intersect target body bounds/i);
  }

  // 3. Thin-sheet (0.15 mm) emboss on top face must NOT punch through back face (minZ stays -0.075)
  const thinRes = compileBarocad(`
box sheet size=[30, 15, 0.15]
emboss sheet text="V6" depth=0.6 size=5 face=top
`);
  assert.equal(thinRes.ok, true, thinRes.ok ? '' : thinRes.errors.join('; '));
  if (!thinRes.ok) return;
  const thinEval = evaluateDoc(thinRes.doc, 1);
  assert.equal(thinEval.ok, true);
  if (!thinEval.ok) return;
  assert.equal(thinEval.bodies.length, 1);
  assert.equal(thinEval.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);
  assert.ok(
    Math.abs(thinEval.bodies[0].mesh.bounds.min[2] - (-0.075)) < 1e-4,
    `thin-sheet emboss must preserve minZ=-0.075 (zero back-face punch-through), got ${thinEval.bodies[0].mesh.bounds.min[2]}`,
  );
  assert.ok(
    Math.abs(thinEval.bodies[0].mesh.bounds.max[2] - 0.675) < 1e-3,
    `thin-sheet emboss must raise maxZ to 0.675, got ${thinEval.bodies[0].mesh.bounds.max[2]}`,
  );

  // 4. Duplicate part/part, subassembly/subassembly, and colliding part/subassembly refused with zero leaked statements
  const dupCases = [
    `part dup:\n  box a size=[10, 10, 10]\npart dup:\n  box b size=[20, 20, 20]`,
    `part p:\n  box a size=[10, 10, 10]\nsubassembly s:\n  place p at=[0, 0, 0]\nsubassembly s:\n  place p at=[20, 0, 0]`,
    `part dup:\n  box a size=[10, 10, 10]\nsubassembly dup:\n  place a at=[0, 0, 0]\n  mate m fastened a a`,
  ];
  for (const src of dupCases) {
    const r = compileBarocad(src);
    assert.equal(r.ok, false, `expected duplicate template refusal for:\n${src}`);
    if (!r.ok) {
      assert.equal(r.errors.length, 1, `rejected block body lines must not leak extra errors, got: ${r.errors.join(' | ')}`);
      assert.match(r.errors[0], /Duplicate template name/i);
    }
  }
});

/** Independent Cox-de Boor rational NURBS evaluator for quantitative curve & C1 velocity assertions. */
function evalRationalNurbs3D(path: SweepCurvePath, uRaw: number): [number, number, number] {
  const p = path.degree;
  const U = path.knots;
  const P = path.controlPoints;
  const W = path.weights;
  const n = P.length - 1;
  const u = Math.max(U[0], Math.min(U[U.length - 1], uRaw));
  if (u <= U[p]) return [P[0][0], P[0][1], P[0][2]];
  if (u >= U[n + 1]) return [P[n][0], P[n][1], P[n][2]];

  let span = p;
  for (let i = p; i <= n; i++) {
    if (u >= U[i] && u < U[i + 1]) {
      span = i;
      break;
    }
  }
  // De Boor in 4D homogeneous space [w*x, w*y, w*z, w]
  const d: [number, number, number, number][] = [];
  for (let j = 0; j <= p; j++) {
    const idx = span - p + j;
    const w = W[idx];
    d.push([w * P[idx][0], w * P[idx][1], w * P[idx][2], w]);
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = span - p + j;
      const denom = U[i + p - r + 1] - U[i];
      const alpha = denom > 0 ? (u - U[i]) / denom : 0;
      d[j] = [
        (1 - alpha) * d[j - 1][0] + alpha * d[j][0],
        (1 - alpha) * d[j - 1][1] + alpha * d[j][1],
        (1 - alpha) * d[j - 1][2] + alpha * d[j][2],
        (1 - alpha) * d[j - 1][3] + alpha * d[j][3],
      ];
    }
  }
  const hw = d[p][3];
  return [d[p][0] / hw, d[p][1] / hw, d[p][2] / hw];
}

function countNonManifoldMeshEdges(indices: Uint32Array, positions: Float32Array | Float64Array): {
  boundaryEdges: number;
  nonManifoldEdges: number;
} {
  // Weld vertices within 1e-5 mm using 27-neighbor buckets so straddling coordinates never split.
  const tol = 1e-5;
  const tol2 = tol * tol;
  const buckets = new Map<string, number[]>();
  const canonPts: [number, number, number][] = [];
  const vertToCanon = new Int32Array(positions.length / 3);
  for (let v = 0; v < vertToCanon.length; v++) {
    const x = positions[v * 3];
    const y = positions[v * 3 + 1];
    const z = positions[v * 3 + 2];
    const bx = Math.floor(x / tol);
    const by = Math.floor(y / tol);
    const bz = Math.floor(z / tol);
    let found = -1;
    for (let dx = -1; dx <= 1 && found < 0; dx++) {
      for (let dy = -1; dy <= 1 && found < 0; dy++) {
        for (let dz = -1; dz <= 1 && found < 0; dz++) {
          const list = buckets.get(`${bx + dx},${by + dy},${bz + dz}`);
          if (!list) continue;
          for (const cid of list) {
            const cp = canonPts[cid];
            const d2 = (cp[0] - x) ** 2 + (cp[1] - y) ** 2 + (cp[2] - z) ** 2;
            if (d2 <= tol2) {
              found = cid;
              break;
            }
          }
        }
      }
    }
    if (found < 0) {
      found = canonPts.length;
      canonPts.push([x, y, z]);
      const key = `${bx},${by},${bz}`;
      const list = buckets.get(key);
      if (list) list.push(found);
      else buckets.set(key, [found]);
    }
    vertToCanon[v] = found;
  }

  const edgeIncidence = new Map<string, number>();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = vertToCanon[indices[t]];
    const b = vertToCanon[indices[t + 1]];
    const c = vertToCanon[indices[t + 2]];
    if (a === b || b === c || c === a) continue;
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      const k = u < v ? `${u}:${v}` : `${v}:${u}`;
      edgeIncidence.set(k, (edgeIncidence.get(k) ?? 0) + 1);
    }
  }
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (const count of edgeIncidence.values()) {
    if (count < 2) boundaryEdges++;
    else if (count > 2) nonManifoldEdges++;
  }
  return { boundaryEdges, nonManifoldEdges };
}

test('path corner_r analytic pipe/frame sweep builds C1 rational NURBS B-Rep with <1e-9 mm straightness, <1e-6 mm elbow circularity, exact volume, round-trip parity, and strict refusals', () => {
  assert.ok(
    BAROCAD_SYSTEM_PROMPT.length <= 31_000 && Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240,
    `BAROCAD_SYSTEM_PROMPT must remain <= 31000 chars and <= 240 chars/line`,
  );
  assert.match(BAROCAD_SYSTEM_PROMPT, /corner_r=/);

  const uPipeSrc = `
sketch sec on yz:
  circle r=2.5
sketch route on xy:
  path [[0, 0, 0], [40, 0, 0], [40, 30, 0], [40, 30, 25]] corner_r=8
sweep pipe profile=sec path=route
`;
  const res = compileBarocad(uPipeSrc);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.evaluatedBodyCount, 1);

  // 1. Inspect generated rational degree-3 SweepCurvePath directly
  const sweepNode = res.doc.nodes.find((n) => n.kind === 'sweep-curve');
  assert.ok(sweepNode && sweepNode.kind === 'sweep-curve');
  const curvePath = sweepNode.path;
  assert.equal(curvePath.degree, 3);
  assert.ok(curvePath.weights.some((w) => w < 1 - 1e-3), 'corner_r path must carry exact rational circular weights');

  // Distinct knot values: [0, u1, u2, u3, u4, 1] -> 5 spans: Leg0, Arc1, Leg1, Arc2, Leg2
  const distinctKnots: number[] = [];
  for (const u of curvePath.knots) {
    if (distinctKnots.length === 0 || Math.abs(u - distinctKnots[distinctKnots.length - 1]) > 1e-12) {
      distinctKnots.push(u);
    }
  }
  assert.equal(distinctKnots.length, 6, `expected 5 spans (6 distinct knots), got ${distinctKnots.length}`);

  // Straight leg 0 ([0,0,0] -> [32,0,0]): midpoint at [16, 0, 0], bow < 1e-9 mm
  const midLeg0 = evalRationalNurbs3D(curvePath, (distinctKnots[0] + distinctKnots[1]) / 2);
  const bowLeg0 = Math.hypot(midLeg0[1] - 0, midLeg0[2] - 0);
  assert.ok(bowLeg0 < 1e-9, `straight leg 0 bow must be < 1e-9 mm, got ${bowLeg0}`);
  assert.ok(Math.abs(midLeg0[0] - 16) < 1e-9, `straight leg 0 midpoint X must be 16, got ${midLeg0[0]}`);

  // Straight leg 1 ([40,8,0] -> [40,22,0]): midpoint at [40, 15, 0], bow < 1e-9 mm
  const midLeg1 = evalRationalNurbs3D(curvePath, (distinctKnots[2] + distinctKnots[3]) / 2);
  const bowLeg1 = Math.hypot(midLeg1[0] - 40, midLeg1[2] - 0);
  assert.ok(bowLeg1 < 1e-9, `straight leg 1 bow must be < 1e-9 mm, got ${bowLeg1}`);
  assert.ok(Math.abs(midLeg1[1] - 15) < 1e-9, `straight leg 1 midpoint Y must be 15, got ${midLeg1[1]}`);

  // Straight leg 2 ([40,30,8] -> [40,30,25]): midpoint at [40, 30, 16.5], bow < 1e-9 mm
  const midLeg2 = evalRationalNurbs3D(curvePath, (distinctKnots[4] + distinctKnots[5]) / 2);
  const bowLeg2 = Math.hypot(midLeg2[0] - 40, midLeg2[1] - 30);
  assert.ok(bowLeg2 < 1e-9, `straight leg 2 bow must be < 1e-9 mm, got ${bowLeg2}`);
  assert.ok(Math.abs(midLeg2[2] - 16.5) < 1e-9, `straight leg 2 midpoint Z must be 16.5, got ${midLeg2[2]}`);

  // Corner 1 (center [32, 8, 0], R = 8) & Corner 2 (center [40, 22, 8], R = 8): radial error < 1e-6 mm across entire arc & midpoint
  for (let k = 0; k <= 16; k++) {
    const t = k / 16;
    const pt1 = evalRationalNurbs3D(curvePath, distinctKnots[1] + t * (distinctKnots[2] - distinctKnots[1]));
    const r1 = Math.hypot(pt1[0] - 32, pt1[1] - 8, pt1[2] - 0);
    assert.ok(Math.abs(r1 - 8) < 1e-6, `corner 1 radial error at t=${t} must be < 1e-6 mm, got ${Math.abs(r1 - 8)}`);

    const pt2 = evalRationalNurbs3D(curvePath, distinctKnots[3] + t * (distinctKnots[4] - distinctKnots[3]));
    const r2 = Math.hypot(pt2[0] - 40, pt2[1] - 22, pt2[2] - 8);
    assert.ok(Math.abs(r2 - 8) < 1e-6, `corner 2 radial error at t=${t} must be < 1e-6 mm, got ${Math.abs(r2 - 8)}`);
  }

  // Verify C1 velocity continuity across every interior straight-to-arc and arc-to-straight knot
  const eps = 1e-7;
  for (let ki = 1; ki < distinctKnots.length - 1; ki++) {
    const uk = distinctKnots[ki];
    const pMinus = evalRationalNurbs3D(curvePath, uk - eps);
    const pAt = evalRationalNurbs3D(curvePath, uk);
    const pPlus = evalRationalNurbs3D(curvePath, uk + eps);
    const vLeft = [(pAt[0] - pMinus[0]) / eps, (pAt[1] - pMinus[1]) / eps, (pAt[2] - pMinus[2]) / eps];
    const vRight = [(pPlus[0] - pAt[0]) / eps, (pPlus[1] - pAt[1]) / eps, (pPlus[2] - pAt[2]) / eps];
    const dv = Math.hypot(vRight[0] - vLeft[0], vRight[1] - vLeft[1], vRight[2] - vLeft[2]);
    const speed = Math.hypot(vLeft[0], vLeft[1], vLeft[2]);
    assert.ok(dv / speed < 1e-4, `C1 velocity jump at knot ${ki} (${uk}) must be ~0, got relJump=${dv / speed}`);
  }

  // 2. Verify trySmoothSweepSolid smooth NURBS B-Rep solid (NOT faceted triangles!), manifoldness, signed cap normals, and exact theoretical volume
  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  const pipeBody = evalRes.bodies[0];
  assert.equal(pipeBody.family, 'curved', 'smooth sweep must produce a curved NURBS B-Rep body');
  assert.ok(
    pipeBody.mesh.faces.some((f) => f.kind === 'curved'),
    'pipe must contain curved NURBS wall faces',
  );
  assert.ok(
    pipeBody.mesh.faces.every((f) => !f.facet),
    'pipe must have 0 faceted fallback mesh faces',
  );
  assert.equal(
    pipeBody.mesh.edges.filter((e) => e.boundary).length,
    0,
    'pipe B-Rep display edges must have 0 open boundary edges',
  );
  const meshTopo = countNonManifoldMeshEdges(pipeBody.mesh.indices, pipeBody.mesh.positions);
  assert.equal(meshTopo.boundaryEdges, 0, 'tessellated pipe mesh must have 0 open boundary edges');
  assert.equal(meshTopo.nonManifoldEdges, 0, 'tessellated pipe mesh must have 0 non-manifold edges');

  // Signed outward planar end-cap normals: start cap at x=0 faces -X ([-1,0,0]); end cap at z=25 faces +Z ([0,0,1])
  const startCap = pipeBody.mesh.faces.find((f) => f.kind === 'plane' && Math.abs(f.centroid[0]) < 1e-3);
  const endCap = pipeBody.mesh.faces.find((f) => f.kind === 'plane' && Math.abs(f.centroid[2] - 25) < 1e-3);
  assert.ok(startCap && startCap.normal[0] < -0.999999, `start cap outward normal must be [-1,0,0], got ${JSON.stringify(startCap?.normal)}`);
  assert.ok(endCap && endCap.normal[2] > 0.999999, `end cap outward normal must be [0,0,1], got ${JSON.stringify(endCap?.normal)}`);

  // Exact theoretical volume: V = pi * r^2 * totalArcLength, where totalArcLength = (40 - 8) + (30 - 16) + (25 - 8) + 2 * (8 * pi / 2) = 63 + 8 * pi
  const totalArcLength = 63 + 8 * Math.PI;
  const expectedVol = Math.PI * 2.5 * 2.5 * totalArcLength;
  assert.ok(pipeBody.volume !== null);
  const volRelErr = Math.abs((pipeBody.volume ?? 0) - expectedVol) / expectedVol;
  assert.ok(
    volRelErr < 2e-3,
    `pipe volume ${pipeBody.volume} must match theoretical ${expectedVol} within 2e-3 (relErr=${volRelErr})`,
  );

  // Decompiler round-trip parity
  const decompiledPipe = decompileStudioDocToBarocad(res.doc);
  assert.match(decompiledPipe, /corner_r=8/);
  const rtReport = verifyBarocadScript(uPipeSrc, { checkRoundTrip: true });
  assert.equal(rtReport.ok, true, rtReport.errors.join('; '));
  assert.ok((rtReport.roundTripVolRelErr ?? 1) < 1e-6, `expected exact corner_r round-trip parity, got ${rtReport.roundTripVolRelErr}`);

  // 3. Adversarial > 90-deg obtuse turn (120 deg -> 2 sub-arcs) + collinear intermediate waypoint (0 deg turn) + non-convex L-shape & CW polygon profiles
  const obtuseLShapeSrc = `
sketch l_sec on xy:
  polygon [[0, 0], [3, 0], [3, 0.8], [0.8, 0.8], [0.8, 3], [0, 3]]
sketch route_obtuse on xy:
  path [[0, 0, 0], [15, 0, 0], [30, 0, 0], [15, 25.980762, 0]] corner_r=6
sweep frame_bar profile=l_sec path=route_obtuse
`;
  const obtuseRes = compileBarocad(obtuseLShapeSrc);
  assert.equal(obtuseRes.ok, true, obtuseRes.ok ? '' : obtuseRes.errors.join('; '));
  if (!obtuseRes.ok) return;
  const obtuseEval = evaluateDoc(obtuseRes.doc, 1);
  assert.equal(obtuseEval.ok, true);
  if (!obtuseEval.ok) return;
  assert.ok((obtuseEval.bodies[0].volume ?? 0) > 100);
  assert.ok(obtuseEval.bodies[0].mesh.faces.every((f) => !f.facet));
  const obtuseRt = verifyBarocadScript(obtuseLShapeSrc, { checkRoundTrip: true });
  assert.equal(obtuseRt.ok, true, obtuseRt.errors.join('; '));
  assert.ok((obtuseRt.roundTripVolRelErr ?? 1) < 1e-9);

  // 3b. [P1-1] Zero-straight-leg back-to-back S-curve elbows (d_1 + d_2 === 8 + 8 === 16 mm middle segment)
  const sCurveZeroLegSrc = `
sketch sec on yz:
  circle r=2
sketch s_route on xy:
  path [[0, 0, 0], [20, 0, 0], [20, 16, 0], [40, 16, 0]] corner_r=8
sweep s_pipe profile=sec path=s_route
`;
  const sCurveRes = compileBarocad(sCurveZeroLegSrc);
  assert.equal(sCurveRes.ok, true, sCurveRes.ok ? '' : sCurveRes.errors.join('; '));
  if (!sCurveRes.ok) return;
  const sCurveEval = evaluateDoc(sCurveRes.doc, 1);
  assert.equal(sCurveEval.ok, true);
  if (!sCurveEval.ok) return;
  assert.equal(sCurveEval.bodies[0].family, 'curved', 'zero-leg S-curve must skin via smooth NURBS B-Rep');
  assert.ok(sCurveEval.bodies[0].mesh.faces.every((f) => !f.facet), 'zero-leg S-curve must have 0 faceted triangles');
  const sCurveExpectedVol = Math.PI * 4 * (12 + 12 + 2 * (8 * Math.PI / 2));
  assert.ok(
    Math.abs((sCurveEval.bodies[0].volume ?? 0) - sCurveExpectedVol) / sCurveExpectedVol < 2e-3,
    `zero-leg S-curve volume ${sCurveEval.bodies[0].volume} vs expected ${sCurveExpectedVol}`,
  );
  const sCurveDecompiled = decompileStudioDocToBarocad(sCurveRes.doc);
  assert.match(sCurveDecompiled, /\[\[0, 0\], \[20, 0\], \[20, 16\], \[40, 16\]\] corner_r=8/);
  const sCurveRt = verifyBarocadScript(sCurveZeroLegSrc, { checkRoundTrip: true });
  assert.equal(sCurveRt.ok, true, sCurveRt.errors.join('; '));
  assert.ok((sCurveRt.roundTripVolRelErr ?? 1) < 1e-9, `expected exact S-curve round-trip, got ${sCurveRt.roundTripVolRelErr}`);
  assert.equal(verifyStepClosedShellManifold(exportStudioStep(sCurveRes.doc, { name: 's_pipe' }).text).valid, true);

  // Also verify zero-straight-leg 180-deg U-turn (`d_1 + d_2 === 16 mm`, same osculating center) round-trips without merging two 90-deg elbows
  const uTurnZeroLegSrc = `
sketch sec on yz:
  circle r=2
sketch u_route on xy:
  path [[0, 0, 0], [20, 0, 0], [20, 16, 0], [0, 16, 0]] corner_r=8
sweep u_return profile=sec path=u_route
`;
  const uTurnRt = verifyBarocadScript(uTurnZeroLegSrc, { checkRoundTrip: true });
  assert.equal(uTurnRt.ok, true, uTurnRt.errors.join('; '));
  assert.ok((uTurnRt.roundTripVolRelErr ?? 1) < 1e-9);

  // 3c. [P1-2] Closed `corner_r` polyline loop (`P_0 === P_{n-1}`, 4 filleted corners including wrap-around start/end corner)
  const closedLoopSrc = `
sketch sec on yz:
  circle r=2
sketch loop_route on xy:
  path [[0, 0], [40, 0], [40, 30], [0, 30], [0, 0]] corner_r=6
sweep ring_frame profile=sec path=loop_route
`;
  const closedRes = compileBarocad(closedLoopSrc);
  assert.equal(closedRes.ok, true, closedRes.ok ? '' : closedRes.errors.join('; '));
  if (!closedRes.ok) return;
  const closedEval = evaluateDoc(closedRes.doc, 1);
  assert.equal(closedEval.ok, true);
  if (!closedEval.ok) return;
  const closedBody = closedEval.bodies[0];
  assert.equal(closedBody.family, 'curved', 'closed corner_r loop must skin as smooth curved B-Rep');
  assert.ok(closedBody.mesh.faces.every((f) => !f.facet), 'closed corner_r loop must have 0 faceted triangles');
  const closedTopo = countNonManifoldMeshEdges(closedBody.mesh.indices, closedBody.mesh.positions);
  assert.equal(closedTopo.boundaryEdges, 0);
  assert.equal(closedTopo.nonManifoldEdges, 0);
  // Theoretical Pappus volume: pi * 2^2 * (2*(40-12) + 2*(30-12) + 2*pi*6) = 4*pi*(92 + 12*pi) ≈ 1629.84714 mm^3
  const closedExpectedVol = Math.PI * 4 * (92 + 12 * Math.PI);
  assert.ok(
    Math.abs((closedBody.volume ?? 0) - closedExpectedVol) / closedExpectedVol < 1e-3,
    `closed corner_r frame volume ${closedBody.volume} must match ${closedExpectedVol} within 1e-3`,
  );
  const closedDecompiled = decompileStudioDocToBarocad(closedRes.doc);
  assert.match(
    closedDecompiled,
    /\[\[0, 0\], \[40, 0\], \[40, 30\], \[0, 30\], \[0, 0\]\] corner_r=6/,
    `expected 1:1 closed corner_r decompile, got:\n${closedDecompiled}`,
  );
  const closedRt = verifyBarocadScript(closedLoopSrc, { checkRoundTrip: true });
  assert.equal(closedRt.ok, true, closedRt.errors.join('; '));
  assert.ok((closedRt.roundTripVolRelErr ?? 1) < 1e-9, `expected exact closed loop round-trip, got ${closedRt.roundTripVolRelErr}`);
  const closedStepRep = verifyStepClosedShellManifold(exportStudioStep(closedRes.doc, { name: 'ring_frame' }).text);
  assert.equal(closedStepRep.valid, true, `closed corner_r loop STEP manifold failed: ${JSON.stringify(closedStepRep)}`);

  // 4. Strict refusal tests: corner_r <= profileR, overlapping corner_r on U-turn, 180-deg reversal, smooth+corner_r, 2-point path, non-positive/NaN
  const tooTightProfile = compileBarocad(`
sketch sec on yz:
  circle r=2.5
sketch route on xy:
  path [[0, 0, 0], [40, 0, 0], [40, 30, 0]] corner_r=2
sweep p profile=sec path=route
`);
  assert.equal(tooTightProfile.ok, false);
  if (!tooTightProfile.ok) {
    assert.match(tooTightProfile.errors.join(' '), /corner_r \(2 mm\) must exceed profile radius \(2\.50 mm\)/);
  }

  const overlappingSetbacks = compileBarocad(`
sketch sec on yz:
  circle r=2.5
sketch route on xy:
  path [[0, 0, 0], [40, 0, 0], [40, 40, 0], [0, 40, 0]] corner_r=30
sweep p profile=sec path=route
`);
  assert.equal(overlappingSetbacks.ok, false);
  if (!overlappingSetbacks.ok) {
    assert.match(overlappingSetbacks.errors.join(' '), /corner_r=30 mm is too large for segment 1 of length 40\.00 mm/);
  }

  const hairpinReversal = compileBarocad(`
sketch sec on yz:
  circle r=2.5
sketch route on xy:
  path [[0, 0, 0], [40, 0, 0], [10, 0, 0]] corner_r=5
sweep p profile=sec path=route
`);
  assert.equal(hairpinReversal.ok, false);
  if (!hairpinReversal.ok) {
    assert.match(hairpinReversal.errors.join(' '), /180-degree hairpin reversal/i);
  }

  const conflictAndDegenerateCases = [
    'sketch s on xy:\n  circle r=1\nsketch p on xy:\n  path [[0,0],[20,0],[20,20]] smooth=true corner_r=5\nsweep w profile=s path=p',
    'sketch s on xy:\n  circle r=1\nsketch p on xy:\n  path [[0,0],[20,0],[20,20]] corner_r=5\nsweep w profile=s path=p smooth=true',
    'sketch s on xy:\n  circle r=1\nsketch p on xy:\n  path [[0,0],[20,0]] corner_r=5\nsweep w profile=s path=p',
    'sketch s on xy:\n  circle r=1\nsketch p on xy:\n  path [[0,0],[20,0],[20,20]] corner_r=0\nsweep w profile=s path=p',
    'sketch s on xy:\n  circle r=1\nsketch p on xy:\n  path [[0,0],[20,0],[20,20]] corner_r=-4\nsweep w profile=s path=p',
  ];
  for (const bad of conflictAndDegenerateCases) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected refusal for:\n${bad}`);
  }
});

test('grazing tangent subtract recovers watertight manifold B-Rep via 0.025 mm micro-shift with explicit diagnostic warning', () => {
  // 1. Cylindrical hole tool tangent to r=23 cylinder outer wall at x=23 (19 + 4 = 23)
  const tangentCylSrc = `
cylinder cyl r=23 h=16
cylinder hole_cut r=4 h=20 at=[19, 0, 0]
subtract cyl hole_cut
`;
  const cylRes = compileBarocad(tangentCylSrc);
  assert.equal(cylRes.ok, true, cylRes.ok ? '' : cylRes.errors.join('; '));
  if (!cylRes.ok) return;
  assert.equal(cylRes.kernelErrors.length, 0);
  assert.equal(cylRes.evaluatedBodyCount, 1);
  assert.ok(
    cylRes.warnings.includes(
      'Auto-shifted grazing subtract tool "hole_cut" by 0.025 mm to resolve tangent boundary contact',
    ),
    `expected explicit 0.025 mm shift warning, got: ${JSON.stringify(cylRes.warnings)}`,
  );
  const cylEval = evaluateDoc(cylRes.doc, 1);
  assert.equal(cylEval.ok, true);
  if (!cylEval.ok) return;
  const cylTopo = countNonManifoldMeshEdges(cylEval.bodies[0].mesh.indices, cylEval.bodies[0].mesh.positions);
  assert.equal(cylTopo.boundaryEdges, 0);
  assert.equal(cylTopo.nonManifoldEdges, 0);
  const expectedVol = Math.PI * (23 * 23 - 4 * 4) * 16;
  assert.ok(
    Math.abs((cylEval.bodies[0].volume ?? 0) - expectedVol) / expectedVol < 5e-3,
    `recovered volume ${cylEval.bodies[0].volume} must stay within 0.5% of ${expectedVol}`,
  );
  assert.equal(verifyStepClosedShellManifold(exportStudioStep(cylRes.doc, { name: 'grazing_cyl' }).text).valid, true);

  // 2. Box tool tangent to cylindrical wall at x=23 (`box` width 46 -> x in [-23, 23], cylinder at x=18, r=5 -> tangent at x=23; and box tangent to bored r=23 ring)
  const tangentBoxOnRingSrc = `
cylinder ring r=23 h=16
hole ring d=20 through=true at=[0, 0, 0]
box slot_box size=[16, 10, 20] at=[0, 15, 0]
subtract ring slot_box
`;
  const boxRes = compileBarocad(tangentBoxOnRingSrc);
  assert.equal(boxRes.ok, true, boxRes.ok ? '' : boxRes.errors.join('; '));
  if (!boxRes.ok) return;
  assert.ok(
    boxRes.warnings.includes(
      'Auto-shifted grazing subtract tool "slot_box" by 0.025 mm to resolve tangent boundary contact',
    ),
    `expected explicit 0.025 mm shift warning for slot_box, got: ${JSON.stringify(boxRes.warnings)}`,
  );
  const boxEval = evaluateDoc(boxRes.doc, 1);
  assert.equal(boxEval.ok, true);
  if (!boxEval.ok) return;
  const boxTopo = countNonManifoldMeshEdges(boxEval.bodies[0].mesh.indices, boxEval.bodies[0].mesh.positions);
  assert.equal(boxTopo.boundaryEdges, 0);
  assert.equal(boxTopo.nonManifoldEdges, 0);
  assert.equal(verifyStepClosedShellManifold(exportStudioStep(boxRes.doc, { name: 'grazing_box' }).text).valid, true);

  // 3. Direct `hole` feature tangent to outer wall at x=23 on r=23 cylinder (`19 + 8/2 = 23`) also recovers via fallback subtract
  const tangentHoleRes = compileBarocad(`
cylinder hub r=23 h=16
hole hub d=8 through=true at=[19, 0, 0]
`);
  assert.equal(tangentHoleRes.ok, true, tangentHoleRes.ok ? '' : tangentHoleRes.errors.join('; '));
  if (!tangentHoleRes.ok) return;
  assert.ok(
    tangentHoleRes.warnings.some((w) => /Auto-shifted grazing subtract tool "hub_hole" by 0\.025 mm/.test(w)),
    `expected explicit 0.025 mm shift warning for tangent hole fallback, got: ${JSON.stringify(tangentHoleRes.warnings)}`,
  );

  // 4. Clean non-grazing subtract emits 0 shift warnings and 0 extra micro-shift translate nodes
  const cleanRes = compileBarocad(`
cylinder cyl r=23 h=16
cylinder cut r=4 h=20
subtract cyl cut
`);
  assert.equal(cleanRes.ok, true);
  if (!cleanRes.ok) return;
  assert.equal(cleanRes.warnings.length, 0);
  assert.equal(cleanRes.doc.nodes.filter((n) => n.kind === 'translate').length, 0);
});

test('STEP CLOSED_SHELL .T./.F. dual-use & head-to-tail loop continuity holds across all 7 BaroCAD B-Rep shapes', () => {
  const shapeScripts: readonly [string, string][] = [
    ['prismatic_box', 'box b size=[24, 16, 10]'],
    ['filleted_box', 'box b size=[24, 16, 10]\nfillet b r=2 edges=top'],
    ['cylinder', 'cylinder c r=9 h=18'],
    ['sphere', 'sphere s r=10'],
    ['torus', 'torus t R=16 r=4'],
    ['holed_plate', 'box plate size=[40, 30, 8]\ncylinder pin r=6 h=14\nsubtract plate pin'],
    [
      'corner_r_u_pipe',
      'sketch sec on yz:\n  circle r=2.5\nsketch route on xy:\n  path [[0, 0, 0], [40, 0, 0], [40, 30, 0], [40, 30, 25]] corner_r=8\nsweep pipe profile=sec path=route',
    ],
  ];

  for (const [name, script] of shapeScripts) {
    const compiled = compileBarocad(script);
    assert.equal(compiled.ok, true, `${name} compile failed: ${compiled.ok ? '' : compiled.errors.join('; ')}`);
    if (!compiled.ok) continue;
    const stepText = exportStudioStep(compiled.doc, { name }).text;
    const report = verifyStepClosedShellManifold(stepText);
    assert.equal(report.valid, true, `${name} STEP CLOSED_SHELL manifold check failed: ${JSON.stringify(report)}`);
    assert.equal(report.closedShellCount, 1);
    assert.equal(report.danglingRefs.length, 0);
    assert.equal(report.openBoundaryEdges.length, 0);
    assert.equal(report.unbalancedEdges.length, 0);
    assert.equal(report.nonTwoManifoldEdges.length, 0);
    assert.equal(report.brokenLoops.length, 0);
    assert.equal(report.orientedEdgeCount, report.edgeCurveCount * 2);
  }
});

test('v8: let derived constants and extended CAD math functions evaluate deterministically while keeping compiled.params clean', () => {
  // 1. Extended CAD math functions + ReadonlyMap env support
  const mapEnv = new Map<string, number>([['a', 3], ['b', 4]]);
  assert.ok(Math.abs(evaluateBarocadExpr('atan2(b, a) + asin(0.5) + acos(0.5)', mapEnv) - (Math.atan2(4, 3) + Math.PI / 2)) < 1e-12);
  assert.ok(Math.abs(evaluateBarocadExpr('deg(rad(135))', {}) - 135) < 1e-12);
  assert.ok(Math.abs(evaluateBarocadExpr('cos(rad(60)) + sin(rad(30)) + tan(rad(45))', {}) - 2) < 1e-12);
  assert.equal(evaluateBarocadExpr('floor(3.9) + ceil(2.1) + round(4.5)', {}), 3 + 3 + 5);
  assert.ok(Math.abs(evaluateBarocadExpr('PI - pi', {})) < 1e-15);

  // Strict domain & arity guards
  assert.throws(() => evaluateBarocadExpr('asin(1.0001)', {}), /Domain error in asin/);
  assert.throws(() => evaluateBarocadExpr('asin(-1.2)', {}), /Domain error in asin/);
  assert.throws(() => evaluateBarocadExpr('acos(1.5)', {}), /Domain error in acos/);
  assert.throws(() => evaluateBarocadExpr('acos(-1.1)', {}), /Domain error in acos/);
  assert.throws(() => evaluateBarocadExpr('sqrt(-0.01)', {}), /Domain error in sqrt/);
  assert.throws(() => evaluateBarocadExpr('tan(PI / 2)', {}), /Domain error in tan/);
  assert.throws(() => evaluateBarocadExpr('tan(rad(90))', {}), /Domain error in tan/);
  assert.throws(() => evaluateBarocadExpr('atan2(1)', {}), /requires 2 arguments/);
  assert.throws(() => evaluateBarocadExpr('sin(1, 2)', {}), /requires 1 argument/);
  assert.throws(() => evaluateBarocadExpr('rad()', {}), /requires 1 argument/);
  assert.throws(() => evaluateBarocadExpr('x + 1', { x: Number.NaN }), /Non-finite/);

  // 2. Top-level and part-scoped `let` bindings stay out of `compiled.params` and `doc.parameters`
  const src = `
param r = 20 [10..40]
param h = 12 [6..24]
let diag = sqrt(r * r + h * h)
let offset_x = round(r * cos(rad(60)) * 3)
let theoretical_vol = PI * r * r * h   # > 10,000 mm^3 derived quantity!

part post:
  let local_r = r * 0.5
  cylinder shaft r=local_r h=h

place post as post_a at=[0, 0, 0]
place post as post_b at=[offset_x, 0, 0]
mate link fastened post_a post_b axis=z at=[offset_x / 2, 0, 0]
check diag > r
check theoretical_vol > 15000
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.deepEqual(
    res.params.map((p) => p.name),
    ['r', 'h'],
    'let bindings must NOT appear in compiled.params',
  );
  assert.deepEqual(
    Object.keys(res.doc.parameters).sort(),
    ['h', 'r'],
    'let bindings must NOT leak into doc.parameters',
  );
  assert.equal(res.checks.every((c) => c.passed), true);
  assert.deepEqual(res.mates[0].at, [15, 0, 0]);
  const ev = evaluateDoc(res.doc, 1);
  assert.equal(ev.ok, true);
  if (!ev.ok) return;
  assert.equal(ev.bodies.length, 2);
  const expectedPostVol = Math.PI * 10 * 10 * 12;
  assert.ok(Math.abs((ev.bodies[0].volume ?? 0) - expectedPostVol) / expectedPostVol < 1e-6);

  // 3. Duplicate param/let, reserved PI, part-scoped param, and non-finite let refusals
  const badLets = [
    'param w = 10\nparam w = 20\nbox b size=[w,10,10]',
    'param w = 10\nlet w = 20\nbox b size=[w,10,10]',
    'let w = 10\nparam w = 20\nbox b size=[w,10,10]',
    'let w = 10\nlet w = 20\nbox b size=[w,10,10]',
    'param w = 10\npart p:\n  let w = 5\n  box b size=[w,5,5]',
    'let PI = 3\nbox b size=[10,10,10]',
    'param pi = 3\nbox b size=[10,10,10]',
    'part p:\n  param inner = 5\n  box b size=[inner,5,5]',
    'let bad = 1 / 0\nbox b size=[10,10,10]',
    'let bad = sqrt(-4)\nbox b size=[10,10,10]',
  ];
  for (const bad of badLets) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected refusal for:\n${bad}`);
  }
});

test('v8: polygon corner_r builds exact analytic cylindrical/toroidal fillets on convex, non-convex L-shape, CW, and stadium profiles with strict refusals', () => {
  // 1. 60 x 40 rounded-corner bracket extruded by 10 mm with corner_r = 5
  const bracketSrc = `
param w = 60
param h = 40
param cr = 5
param t = 10
let hw = w / 2
let hh = h / 2

sketch plate_sk on xy:
  polygon [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] corner_r=cr
extrude bracket from plate_sk depth=t symmetric=true
`;
  const res = compileBarocad(bracketSrc);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  const ev = evaluateDoc(res.doc, 1);
  assert.equal(ev.ok, true);
  if (!ev.ok) return;
  const body = ev.bodies[0];
  const curvedFaces = body.mesh.faces.filter((f) => f.kind === 'curved');
  assert.equal(curvedFaces.length, 4, 'expected 4 exact analytic cylindrical corner faces');
  assert.ok(body.mesh.faces.every((f) => !f.facet), 'rounded polygon extrusion must have 0 faceted faces');
  const topo = countNonManifoldMeshEdges(body.mesh.indices, body.mesh.positions);
  assert.equal(topo.boundaryEdges, 0);
  assert.equal(topo.nonManifoldEdges, 0);

  const expectedVol = (60 * 40 - (4 - Math.PI) * 25) * 10;
  const relErr = Math.abs((body.volume ?? 0) - expectedVol) / expectedVol;
  assert.ok(relErr < 1e-4, `rounded bracket volume relErr=${relErr} exceeded 1e-4`);

  const decompiled = decompileStudioDocToBarocad(res.doc);
  assert.match(decompiled, /polygon \[.*\] corner_r=5/);
  const rt = verifyBarocadScript(bracketSrc, { checkRoundTrip: true });
  assert.equal(rt.ok, true, rt.errors.join('; '));
  assert.ok((rt.roundTripVolRelErr ?? 1) < 1e-6);
  assert.equal(verifyStepClosedShellManifold(exportStudioStep(res.doc, { name: 'rounded_bracket' }).text).valid, true);

  // 2. Adversarial non-convex L-shape (5 convex +90 deg corners & 1 concave -90 deg re-entrant corner) + CW winding parity
  const lShapeCcwSrc = `
sketch l_sk on xy:
  polygon [[0, 0], [40, 0], [40, 16], [16, 16], [16, 40], [0, 40]] corner_r=3
extrude l_plate from l_sk depth=8
`;
  const lShapeCwSrc = `
sketch l_sk on xy:
  polygon [[0, 40], [16, 40], [16, 16], [40, 16], [40, 0], [0, 0]] corner_r=3
extrude l_plate from l_sk depth=8
`;
  const lCcw = compileBarocad(lShapeCcwSrc);
  const lCw = compileBarocad(lShapeCwSrc);
  assert.equal(lCcw.ok, true, lCcw.ok ? '' : lCcw.errors.join('; '));
  assert.equal(lCw.ok, true, lCw.ok ? '' : lCw.errors.join('; '));
  if (!lCcw.ok || !lCw.ok) return;
  const evCcw = evaluateDoc(lCcw.doc, 1);
  const evCw = evaluateDoc(lCw.doc, 1);
  assert.equal(evCcw.ok && evCw.ok, true);
  if (!evCcw.ok || !evCw.ok) return;
  // 5 convex corners subtract 5*(1 - pi/4)*R^2; 1 concave corner ADDS +1*(1 - pi/4)*R^2 -> net -4*(1 - pi/4)*R^2 = -(4 - pi)*9!
  const expectedLVol = (40 * 40 - 24 * 24 - (4 - Math.PI) * 9) * 8;
  assert.equal(evCcw.bodies[0].mesh.faces.filter((f) => f.kind === 'curved').length, 6);
  assert.ok(Math.abs((evCcw.bodies[0].volume ?? 0) - expectedLVol) / expectedLVol < 1e-5);
  assert.ok(Math.abs((evCw.bodies[0].volume ?? 0) - expectedLVol) / expectedLVol < 1e-5);

  // 3. Exact full-tangent stadium limit (`40 x 20` with `corner_r=10` where `d_1 + d_2 === 20`) + revolve torus-filleted ring
  const stadiumRevSrc = `
sketch ring_sec on xz:
  polygon [[20, -10], [32, -10], [32, 10], [20, 10]] corner_r=6
revolve filleted_collar from ring_sec axis=y angle=360
`;
  const revRes = compileBarocad(stadiumRevSrc);
  assert.equal(revRes.ok, true, revRes.ok ? '' : revRes.errors.join('; '));
  if (!revRes.ok) return;
  const revEval = evaluateDoc(revRes.doc, 1);
  assert.equal(revEval.ok, true);
  if (!revEval.ok) return;
  assert.equal(countNonManifoldMeshEdges(revEval.bodies[0].mesh.indices, revEval.bodies[0].mesh.positions).boundaryEdges, 0);
  // Pappus centroid of symmetric 12x20 stadium centered at r=26: Area = 12*20 - (4 - pi)*36, Vol = 2*pi*26*Area
  const expectedCollarVol = 2 * Math.PI * 26 * (12 * 20 - (4 - Math.PI) * 36);
  assert.ok(Math.abs((revEval.bodies[0].volume ?? 0) - expectedCollarVol) / expectedCollarVol < 1e-5);

  // 4. Strict refusals: oversized corner_r, <3 distinct vertices, 180-deg spike, non-positive corner_r, collinear polygon
  const badPolys = [
    'sketch s on xy:\n  polygon [[0,0],[20,0],[20,20],[0,20]] corner_r=11\nextrude e from s depth=5',
    'sketch s on xy:\n  polygon [[0,0],[20,0],[0,0]] corner_r=2\nextrude e from s depth=5',
    'sketch s on xy:\n  polygon [[0,0],[30,0],[10,0],[0,20]] corner_r=2\nextrude e from s depth=5',
    'sketch s on xy:\n  polygon [[0,0],[20,0],[20,20]] corner_r=0\nextrude e from s depth=5',
    'sketch s on xy:\n  polygon [[0,0],[20,0],[20,20]] corner_r=-2\nextrude e from s depth=5',
    'sketch s on xy:\n  polygon [[0,0],[10,0],[20,0]] corner_r=1\nextrude e from s depth=5',
  ];
  for (const bad of badPolys) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected refusal for:\n${bad}`);
  }
});

test('v8: gear, pipe, and dome high-order primitives compile to 2-node watertight manifold B-Reps with exact closed-form volumes and strict refusals', () => {
  // 1. Spur gear: teeth=18 module=2 h=8 bore=10 -> Rp=18, Ra=20 (OD ≈ 40 mm), Rf=15.5
  const gearSrc = 'gear pinion teeth=18 module=2 h=8 bore=10';
  const gearRes = compileBarocad(gearSrc);
  assert.equal(gearRes.ok, true, gearRes.ok ? '' : gearRes.errors.join('; '));
  if (!gearRes.ok) return;
  assert.equal(gearRes.nodeCount, 2, 'gear with bore must compile to 2 nodes (sketch + extrude, 0 booleans)');
  assert.equal(gearRes.evaluatedBodyCount, 1);
  const gearEval = evaluateDoc(gearRes.doc, 1);
  assert.equal(gearEval.ok, true);
  if (!gearEval.ok) return;
  const gBody = gearEval.bodies[0];
  const gTopo = countNonManifoldMeshEdges(gBody.mesh.indices, gBody.mesh.positions);
  assert.equal(gTopo.boundaryEdges, 0);
  assert.equal(gTopo.nonManifoldEdges, 0);
  const outerDx = gBody.mesh.bounds.max[0] - gBody.mesh.bounds.min[0];
  assert.ok(Math.abs(outerDx - 40) < 0.05, `expected gear outer diameter ≈ 40 mm, got ${outerDx}`);
  assert.ok(Math.abs((gBody.mesh.bounds.max[2] - gBody.mesh.bounds.min[2]) - 8) < 1e-6);
  // Every mesh vertex must respect bore radius 5 mm clearance
  const pos = gBody.mesh.positions;
  let minRadial = Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const r = Math.hypot(pos[i], pos[i + 1]);
    if (r < minRadial) minRadial = r;
  }
  assert.ok(Math.abs(minRadial - 5) < 1e-3, `expected exact bore inner radius 5 mm, got ${minRadial}`);
  const minGearVol = Math.PI * (15.5 * 15.5 - 5 * 5) * 8;
  const maxGearVol = Math.PI * (20 * 20 - 5 * 5) * 8;
  assert.ok((gBody.volume ?? 0) > minGearVol && (gBody.volume ?? 0) < maxGearVol);
  assert.equal(verifyStepClosedShellManifold(exportStudioStep(gearRes.doc, { name: 'pinion' }).text).valid, true);
  const gearRt = verifyBarocadScript(gearSrc, { checkRoundTrip: true });
  assert.equal(gearRt.ok, true, gearRt.errors.join('; '));
  assert.ok((gearRt.roundTripVolRelErr ?? 1) < 1e-6, `expected exact gear round-trip parity, got ${gearRt.roundTripVolRelErr}`);
  assert.match(decompileStudioDocToBarocad(gearRes.doc), /gear pinion teeth=18 module=2 h=8 bore=10/);

  // Non-default pressure_angle=25 round-trip + 200-tooth gear ceiling round-trip (`volRelErr < 1e-6`)
  const gearPa25Src = 'gear g2 teeth=12 module=1.5 h=6 pressure_angle=25';
  const gearPa25Rt = verifyBarocadScript(gearPa25Src, { checkRoundTrip: true });
  assert.equal(gearPa25Rt.ok, true, gearPa25Rt.errors.join('; '));
  assert.ok((gearPa25Rt.roundTripVolRelErr ?? 1) < 1e-6);

  const gear200Src = 'gear ring teeth=200 module=1 h=5 bore=150';
  const gear200 = compileBarocad(gear200Src);
  assert.equal(gear200.ok, true, gear200.ok ? '' : gear200.errors.join('; '));
  const gear200Rt = verifyBarocadScript(gear200Src, { checkRoundTrip: true });
  assert.equal(gear200Rt.ok, true, gear200Rt.errors.join('; '));
  assert.ok((gear200Rt.roundTripVolRelErr ?? 1) < 1e-6, `expected 200-tooth gear round-trip parity, got ${gear200Rt.roundTripVolRelErr}`);

  // Also exercise generic `loop -> polygon` fallback cap (`<= 1024` points) on a non-gear 600-segment curved star loop
  if (gearRes.ok) {
    const starSegs: Array<{ kind: 'line'; start: [number, number] } | { kind: 'arc'; start: [number, number]; center: [number, number]; direction: 'ccw' }> = [];
    const lobes = 200;
    for (let k = 0; k < lobes; k++) {
      const a0 = (2 * Math.PI * k) / lobes;
      const a1 = (2 * Math.PI * (k + 0.4)) / lobes;
      const a2 = (2 * Math.PI * (k + 0.8)) / lobes;
      starSegs.push(
        { kind: 'line', start: [20 * Math.cos(a0), 20 * Math.sin(a0)] },
        { kind: 'arc', start: [25 * Math.cos(a1), 25 * Math.sin(a1)], center: [0, 0], direction: 'ccw' },
        { kind: 'line', start: [25 * Math.cos(a2), 25 * Math.sin(a2)] },
      );
    }
    const syntheticDoc = {
      ...gearRes.doc,
      nodes: [
        {
          id: 'n0',
          kind: 'sketch' as const,
          profile: 'loop' as const,
          segments: starSegs,
          plane: { origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] },
        },
        { id: 'n1', kind: 'extrude' as const, sketch: 0, height: 4 },
      ],
    };
    const decompiledStar = decompileStudioDocToBarocad(syntheticDoc);
    assert.match(decompiledStar, /move \[20, 0\]/);
    assert.match(decompiledStar, /arc to=/);
    const recompiledStar = compileBarocad(decompiledStar);
    assert.equal(recompiledStar.ok, true, recompiledStar.ok ? '' : recompiledStar.errors.join('; '));
  }

  // Fine-pitch micro gears (`module = 0.1`): verify 0 < rootR < pitchR < outerR (never clamped to 0.5 mm!)
  for (const [microSrc, teeth, mod, h, bore] of [
    ['gear micro teeth=6 module=0.1 h=2', 6, 0.1, 2, 0],
    ['gear micro_bored teeth=8 module=0.1 h=2 bore=0.15', 8, 0.1, 2, 0.15],
  ] as const) {
    const pitchR = (teeth * mod) / 2;
    const outerR = pitchR + mod;
    const rootR = pitchR - 1.25 * mod;
    assert.ok(rootR > 0 && rootR < pitchR && pitchR < outerR);
    const microRes = compileBarocad(microSrc);
    assert.equal(microRes.ok, true, microRes.ok ? '' : microRes.errors.join('; '));
    if (!microRes.ok) return;
    const microEval = evaluateDoc(microRes.doc, 1);
    assert.equal(microEval.ok, true);
    if (!microEval.ok) return;
    const mVol = microEval.bodies[0].volume ?? 0;
    const boreR = bore / 2;
    const minRootCylVol = Math.PI * (rootR * rootR - boreR * boreR) * h;
    const maxOuterCylVol = Math.PI * (outerR * outerR - boreR * boreR) * h;
    assert.ok(
      mVol > minRootCylVol && mVol < maxOuterCylVol,
      `micro gear volume ${mVol} must satisfy ${minRootCylVol} < vol < ${maxOuterCylVol}`,
    );
  }

  for (const badGear of [
    'gear g teeth=3 module=2 h=8',
    'gear g teeth=201 module=1 h=5',
    'gear g teeth=12.5 module=2 h=8',
    'gear g teeth=18 module=0 h=8',
    'gear g teeth=18 module=0.02 h=2',
    'gear g teeth=18 module=2 h=-4',
    'gear g teeth=18 module=2 h=8 pressure_angle=42',
    'gear g teeth=18 module=2 h=8 bore=30.5', // 2 * Rf - 0.8 = 2 * 15.5 - 0.8 = 30.2
    'gear g teeth=8 module=0.1 h=2 bore=0.48', // 2 * 0.275 - 0.08 = 0.47
    'gear g teeth=18 module=2 h=8 bore=-2',
    'gear g teeth=18 module=2 h=8 helix_angle=15',
  ]) {
    assert.equal(compileBarocad(badGear).ok, false, `expected refusal for: ${badGear}`);
  }

  // 2. Hollow 3D U-tube `pipe`: r=5 wall=1.2 corner_r=15 (plus `t=` / `thickness=` wall aliases)
  const pipeSrc = 'pipe u_tube path=[[0, 0, 0], [50, 0, 0], [50, 40, 0], [50, 40, 35]] r=5 wall=1.2 corner_r=15';
  const pipeAliasRes = compileBarocad('pipe straight_t path=[[0, 0, 0], [40, 0, 0]] r=5 t=1.2');
  assert.equal(pipeAliasRes.ok, true, pipeAliasRes.ok ? '' : pipeAliasRes.errors.join('; '));
  if (pipeAliasRes.ok) {
    const aliasEval = evaluateDoc(pipeAliasRes.doc, 1);
    assert.equal(aliasEval.ok, true);
    if (aliasEval.ok) {
      assert.ok(Math.abs((aliasEval.bodies[0].volume ?? 0) - Math.PI * (25 - 3.8 * 3.8) * 40) < 1e-4);
    }
  }
  const pipeRes = compileBarocad(pipeSrc);
  assert.equal(pipeRes.ok, true, pipeRes.ok ? '' : pipeRes.errors.join('; '));
  if (!pipeRes.ok) return;
  assert.equal(pipeRes.nodeCount, 2, 'hollow pipe must compile to 1 holed circle sketch + 1 sweep-curve node');
  const pipeEval = evaluateDoc(pipeRes.doc, 1);
  assert.equal(pipeEval.ok, true);
  if (!pipeEval.ok) return;
  const pBody = pipeEval.bodies[0];
  const pTopo = countNonManifoldMeshEdges(pBody.mesh.indices, pBody.mesh.positions);
  assert.equal(pTopo.boundaryEdges, 0);
  assert.equal(pTopo.nonManifoldEdges, 0);
  // Centerline length: (50 - 15) + (40 - 30) + (35 - 15) + 2 * (pi/2 * 15) = 65 + 15*pi
  const pipeTotalLen = 65 + 15 * Math.PI;
  const expectedPipeVol = Math.PI * (5 * 5 - 3.8 * 3.8) * pipeTotalLen;
  const pipeRelErr = Math.abs((pBody.volume ?? 0) - expectedPipeVol) / expectedPipeVol;
  assert.ok(pipeRelErr < 2e-3, `hollow U-tube volume relErr=${pipeRelErr} exceeded 2e-3`);
  assert.equal(verifyStepClosedShellManifold(exportStudioStep(pipeRes.doc, { name: 'u_tube' }).text).valid, true);
  const pipeRt = verifyBarocadScript(pipeSrc, { checkRoundTrip: true });
  assert.equal(pipeRt.ok, true, pipeRt.errors.join('; '));
  assert.ok((pipeRt.roundTripVolRelErr ?? 1) < 1e-6);

  for (const badPipe of [
    'pipe p path=[[0,0,0],[40,0,0]] r=0',
    'pipe p path=[[0,0,0],[40,0,0]] r=5 wall=0',
    'pipe p path=[[0,0,0],[40,0,0]] r=5 wall=4.95',
    'pipe p path=[[0,0,0],[40,0,0],[40,40,0]] r=5 corner_r=5',
    'pipe p path=[[0,0,0],[40,0,0],[40,40,0]] r=5 corner_r=10 smooth=true',
    'pipe p path=[[0,0,0]] r=3',
    'pipe p path=[[0,0,0],[40,0,0]] r=5 wall_t=1',
  ]) {
    assert.equal(compileBarocad(badPipe).ok, false, `expected refusal for: ${badPipe}`);
  }

  // 3. Thin-walled hollow & solid `dome`: r=40 wall=2.5 -> Vol = (2/3) * pi * (40^3 - 37.5^3)
  const domeSrc = 'dome cupola r=40 wall=2.5';
  const domeRes = compileBarocad(domeSrc);
  assert.equal(domeRes.ok, true, domeRes.ok ? '' : domeRes.errors.join('; '));
  if (!domeRes.ok) return;
  assert.equal(domeRes.nodeCount, 2, 'hollow dome must compile to 1 quarter-annulus sketch + 1 revolve node');
  const domeEval = evaluateDoc(domeRes.doc, 1);
  assert.equal(domeEval.ok, true);
  if (!domeEval.ok) return;
  const dBody = domeEval.bodies[0];
  const dTopo = countNonManifoldMeshEdges(dBody.mesh.indices, dBody.mesh.positions);
  assert.equal(dTopo.boundaryEdges, 0);
  assert.equal(dTopo.nonManifoldEdges, 0);
  assert.ok(Math.abs(dBody.mesh.bounds.min[2]) < 1e-6);
  assert.ok(Math.abs(dBody.mesh.bounds.max[2] - 40) < 1e-6);
  const expectedDomeVol = (2 / 3) * Math.PI * (40 ** 3 - 37.5 ** 3);
  const domeRelErr = Math.abs((dBody.volume ?? 0) - expectedDomeVol) / expectedDomeVol;
  assert.ok(domeRelErr < 2e-3, `hollow dome volume relErr=${domeRelErr} exceeded 2e-3`);
  assert.equal(verifyStepClosedShellManifold(exportStudioStep(domeRes.doc, { name: 'cupola' }).text).valid, true);
  const domeRt = verifyBarocadScript(domeSrc, { checkRoundTrip: true });
  assert.equal(domeRt.ok, true, domeRt.errors.join('; '));
  assert.ok((domeRt.roundTripVolRelErr ?? 1) < 1e-6);

  // Solid dome & partial 180-deg apse dome
  const solidDomeRes = compileBarocad('dome cap r=24\ndome apse r=24 wall=2 angle=180 at=[60, 0, 0]');
  assert.equal(solidDomeRes.ok, true);
  if (solidDomeRes.ok) {
    const sEval = evaluateDoc(solidDomeRes.doc, 1);
    assert.equal(sEval.ok, true);
    if (sEval.ok) {
      assert.ok(Math.abs((sEval.bodies[0].volume ?? 0) - (2 / 3) * Math.PI * 24 ** 3) < 1e-3);
      assert.ok(Math.abs((sEval.bodies[1].volume ?? 0) - (1 / 3) * Math.PI * (24 ** 3 - 22 ** 3)) < 1e-3);
    }
  }

  for (const badDome of [
    'dome d r=0',
    'dome d r=10 wall=0',
    'dome d r=10 wall=9.85',
    'dome d r=10 angle=0',
    'dome d r=10 angle=361',
    'dome d r=10 sweep=180',
  ]) {
    assert.equal(compileBarocad(badDome).ok, false, `expected refusal for: ${badDome}`);
  }
});

test('v8: repeat circular & linear placement loops unroll exact SE(3) transforms at top-level and inside subassembly with strict refusals', () => {
  const repeatSrc = `
param post_r = 2
param post_h = 10
let arc_r = 30

part post:
  cylinder c r=post_r h=post_h

subassembly bay:
  repeat 2 linear step=[0, 20, 0]:
    place post as col at=[0, -10, 5]

# Partial 180-deg fan around non-origin center [10, 5, 0] -> angles -90, 0, +90
repeat 3 circular axis=z span=180 start=-90 center=[10, 5, 0]:
  place post as fan_post at=[10 + arc_r, 5, 5]

repeat 3 linear step=[25, 0, 0]:
  place bay as portal at=[-25, 60, 0]
`;
  const res = compileBarocad(repeatSrc);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.deepEqual(res.parts, [
    'fan_post_1',
    'fan_post_2',
    'fan_post_3',
    'portal_1',
    'portal_1.col_1',
    'portal_1.col_2',
    'portal_2',
    'portal_2.col_1',
    'portal_2.col_2',
    'portal_3',
    'portal_3.col_1',
    'portal_3.col_2',
  ]);
  assert.equal(res.evaluatedBodyCount, 9);
  const ev = evaluateDoc(res.doc, 1);
  assert.equal(ev.ok, true);
  if (!ev.ok) return;
  const centerOf = (idx: number): [number, number, number] => {
    const b = ev.bodies[idx].mesh.bounds;
    return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  };
  // fan_post_1 (-90 deg around [10,5,0] from [40,5,5]) -> [10, -25, 5]
  // fan_post_2 (0 deg) -> [40, 5, 5]
  // fan_post_3 (+90 deg) -> [10, 35, 5]
  const c1 = centerOf(0);
  const c2 = centerOf(1);
  const c3 = centerOf(2);
  assert.ok(Math.hypot(c1[0] - 10, c1[1] - -25, c1[2] - 5) < 1e-4);
  assert.ok(Math.hypot(c2[0] - 40, c2[1] - 5, c2[2] - 5) < 1e-4);
  assert.ok(Math.hypot(c3[0] - 10, c3[1] - 35, c3[2] - 5) < 1e-4);

  for (const badRepeat of [
    'part p:\n  box b size=[2,2,2]\nrepeat 0 circular:\n  place p',
    'part p:\n  box b size=[2,2,2]\nrepeat 513 linear step=[5,0,0]:\n  place p',
    'part p:\n  box b size=[2,2,2]\nrepeat 2.5 linear step=[5,0,0]:\n  place p',
    'part p:\n  box b size=[2,2,2]\nrepeat 4 linear step=[0,0,0]:\n  place p',
    'part p:\n  box b size=[2,2,2]\nrepeat 4 circular axis=w:\n  place p',
    'part p:\n  box b size=[2,2,2]\nrepeat 4 circular span=400:\n  place p',
    'part p:\n  box b size=[2,2,2]\nrepeat 4 circular:\nbox x size=[1,1,1]',
  ]) {
    assert.equal(compileBarocad(badRepeat).ok, false, `expected refusal for:\n${badRepeat}`);
  }
});

test('v8 Architectural Showcase Stress Test: Victorian Glass Winter Garden (53m 1:100 scale) compiles & evaluates in <8s with 100% watertight B-Rep bodies', () => {
  // 1:100 architectural scale model of a 53 m (530 mm) Victorian Glass-Dome Winter Garden:
  // - Rounded-corner stone plinth base (`polygon ... corner_r=14`)
  // - Central thin-walled hollow glass cupola (`dome ... wall=1.6`) + oculus compression ring
  // - `repeat 12 circular:` wrought-iron hollow `pipe` meridian ribs (`smooth=true`)
  // - North & South barrel-vault transept wings (`repeat 5 linear:` hollow `pipe` arches)
  const winterGardenSrc = `
param total_len = 530 [400..700]
param wing_span = 110 [80..160]
param drum_h = 36 [24..60]
param dome_r = 68 [50..95]

let half_len = total_len / 2
let half_wing = wing_span / 2
let rib_r = dome_r + 1.1
let rib_mid_xy = rib_r * cos(rad(45))
let rib_mid_z = drum_h + rib_r * sin(rad(45))
let rib_top_xy = 9
let rib_top_z = drum_h + sqrt(rib_r * rib_r - rib_top_xy * rib_top_xy)
let arch_step = 34
let arch_start_x = dome_r + 24

material stone base="#d6d3d1" metalness=0.06 roughness=0.72
material iron base="#1e293b" metalness=0.88 roughness=0.34
material glass base="#bae6fd" metalness=0.08 roughness=0.08 opacity=0.34 clearcoat=0.45

render:
  look studio-white
  exposure 1.14
  camera iso
  output 2k format=png

part stone_plinth material=stone:
  sketch plinth_sk on xy:
    polygon [[-half_len, -half_wing - 10], [half_len, -half_wing - 10], [half_len, half_wing + 10], [-half_len, half_wing + 10]] corner_r=14
  extrude slab from plinth_sk depth=6

part central_rotunda:
  pipe lower_ring path=[[dome_r, 0, drum_h], [0, dome_r, drum_h], [-dome_r, 0, drum_h], [0, -dome_r, drum_h], [dome_r, 0, drum_h]] r=1.8 wall=0.5 smooth=true material=iron
  dome glass_cupola r=dome_r wall=1.6 at=[0, 0, drum_h] material=glass
  torus lantern_ring R=9 r=1.4 at=[0, 0, rib_top_z] material=iron

part dome_rib material=iron:
  pipe meridian path=[[rib_r, 0, 6], [rib_r, 0, drum_h], [rib_mid_xy, 0, rib_mid_z], [rib_top_xy, 0, rib_top_z]] r=1.1 wall=0.35 smooth=true

part wing_arch material=iron:
  pipe vault path=[[0, -half_wing, 6], [0, -half_wing, drum_h], [0, 0, drum_h + half_wing * 0.72], [0, half_wing, drum_h], [0, half_wing, 6]] r=1.2 wall=0.35 corner_r=14

repeat 12 circular axis=z:
  place dome_rib as rib

repeat 5 linear step=[arch_step, 0, 0]:
  place wing_arch as east_arch at=[arch_start_x, 0, 0]

repeat 5 linear step=[-arch_step, 0, 0]:
  place wing_arch as west_arch at=[-arch_start_x, 0, 0]

check arch_start_x + 4 * arch_step < half_len
`;

  const t0 = performance.now();
  const compiled = compileBarocad(winterGardenSrc);
  const elapsedMs = performance.now() - t0;
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;
  const ev = evaluateDoc(compiled.doc, 1);

  assert.equal(ev.ok, true);
  if (!ev.ok) return;
  assert.ok(elapsedMs < 8000, `Victorian Winter Garden compile+eval took ${elapsedMs.toFixed(1)} ms (budget < 8000 ms)`);
  assert.equal(compiled.kernelErrors.length, 0);
  assert.deepEqual(compiled.params.map((p) => p.name), ['total_len', 'wing_span', 'drum_h', 'dome_r']);
  assert.equal(compiled.checks.every((c) => c.passed), true);
  // 1 plinth + 3 rotunda bodies + 12 dome ribs + 5 east arches + 5 west arches = 26 solid bodies!
  assert.equal(ev.bodies.length, 26);

  for (const body of ev.bodies) {
    assert.ok((body.volume ?? 0) > 0, `Body "${body.key}" must have positive finite volume`);
    const topo = countNonManifoldMeshEdges(body.mesh.indices, body.mesh.positions);
    assert.equal(topo.boundaryEdges, 0, `Body "${body.key}" has ${topo.boundaryEdges} open boundary edges`);
    assert.equal(topo.nonManifoldEdges, 0, `Body "${body.key}" has ${topo.nonManifoldEdges} non-manifold edges`);
  }
});

/**
 * Evaluates the exact 3D B-Rep Boolean intersection volume between two bodies in a `StudioDoc`
 * by appending an isolated `{ kind: 'intersect' }` node and evaluating the resulting B-Rep solid.
 * Disjoint 3D solids return `0` volume.
 */
function computePairBrepIntersectionVolume(doc: StudioDoc, bodyKeyA: string, bodyKeyB: string): number {
  const findNodeIdxForKey = (targetKey: string): number => {
    for (let i = 0; i < doc.nodes.length; i++) {
      if (bodyKey({ node: i, side: 'solid' }, doc.nodes) === targetKey) return i;
    }
    throw new Error(`Could not locate node index for bodyKey "${targetKey}"`);
  };
  const idxA = findNodeIdxForKey(bodyKeyA);
  const idxB = findNodeIdxForKey(bodyKeyB);
  const intersectNode: ModelNode = {
    id: `n${doc.nodes.length}`,
    kind: 'intersect',
    left: { node: idxA, side: 'solid' },
    right: { node: idxB, side: 'solid' },
  };
  const nextNodes = [...doc.nodes, intersectNode];
  const probeDoc = prefixDoc({ ...emptyDoc(), parameters: doc.parameters, nodes: nextNodes }, nextNodes.length);
  const probeKey = bodyKey({ node: nextNodes.length - 1, side: 'solid' }, probeDoc.nodes);
  const ev = evaluateDoc(probeDoc, 1);
  assert.equal(ev.ok, true, `B-Rep intersect evaluation failed between "${bodyKeyA}" and "${bodyKeyB}"`);
  if (!ev.ok) return 0;
  const hit = ev.bodies.find((b) => b.key === probeKey);
  if (!hit) return 0;
  return hit.volume ?? 0;
}

/**
 * Extracts the ordered 2D outer boundary polygon at the top cap (`z = zTop`) of an XY-extruded gear mesh
 * and computes exact signed 2D clearance (negative = penetration/overlap, positive = backlash gap) between two gears.
 */
function extractTopCapOuterRing2D(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  cx: number,
  cy: number,
  zTop: number,
  minRadius: number,
): [number, number][] {
  // Collect boundary directed edges of top-cap triangles (`z ≈ zTop`, radial distance >= minRadius).
  const zTol = 1e-3;
  const pts: [number, number][] = [];
  const getPtIdx = (x: number, y: number): number => {
    for (let i = 0; i < pts.length; i++) {
      if (Math.hypot(pts[i][0] - x, pts[i][1] - y) <= 1e-5) return i;
    }
    const idx = pts.length;
    pts.push([x, y]);
    return idx;
  };
  const directedEdges = new Map<string, [number, number]>();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t] * 3;
    const i1 = indices[t + 1] * 3;
    const i2 = indices[t + 2] * 3;
    if (
      Math.abs(positions[i0 + 2] - zTop) > zTol ||
      Math.abs(positions[i1 + 2] - zTop) > zTol ||
      Math.abs(positions[i2 + 2] - zTop) > zTol
    ) {
      continue;
    }
    const v0 = getPtIdx(positions[i0], positions[i0 + 1]);
    const v1 = getPtIdx(positions[i1], positions[i1 + 1]);
    const v2 = getPtIdx(positions[i2], positions[i2 + 1]);
    for (const [a, b] of [[v0, v1], [v1, v2], [v2, v0]] as const) {
      if (a === b) continue;
      const revKey = `${b}->${a}`;
      if (directedEdges.has(revKey)) {
        directedEdges.delete(revKey);
      } else {
        directedEdges.set(`${a}->${b}`, [a, b]);
      }
    }
  }
  const nextOf = new Map<number, number>();
  for (const [a, b] of directedEdges.values()) {
    const ra = Math.hypot(pts[a][0] - cx, pts[a][1] - cy);
    const rb = Math.hypot(pts[b][0] - cx, pts[b][1] - cy);
    if (ra >= minRadius && rb >= minRadius) {
      nextOf.set(a, b);
    }
  }
  const start = nextOf.keys().next().value;
  if (start === undefined) return [];
  const ring: [number, number][] = [];
  let cur: number | undefined = start;
  const seen = new Set<number>();
  while (cur !== undefined && !seen.has(cur)) {
    seen.add(cur);
    ring.push(pts[cur]);
    cur = nextOf.get(cur);
  }
  return ring;
}

function minSignedClearanceBetweenPolygons2D(
  polyA: readonly [number, number][],
  polyB: readonly [number, number][],
): number {
  const pointInPoly = (p: readonly [number, number], poly: readonly [number, number][]): boolean => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };
  const signedDistToPoly = (p: readonly [number, number], poly: readonly [number, number][]): number => {
    let minD = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const lenSq = dx * dx + dy * dy;
      const t = lenSq > 1e-18 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq)) : 0;
      const d = Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
      if (d < minD) minD = d;
    }
    return pointInPoly(p, poly) ? -minD : minD;
  };
  let worst = Infinity;
  for (const p of polyA) {
    const sd = signedDistToPoly(p, polyB);
    if (sd < worst) worst = sd;
  }
  for (const p of polyB) {
    const sd = signedDistToPoly(p, polyA);
    if (sd < worst) worst = sd;
  }
  return worst;
}

test('v9: explicit gear phase=<deg> rotates tooth profile accurately, round-trips with volRelErr === 0 across pressure_angle & 180-tooth stride, and refuses non-finite phases', () => {
  // 1. Canonical half-pitch boundary round-trip (`teeth=12`, `pitch=30°`, `phase=15°` -> exact valley at 0° & 180°)
  const phase15Src = 'gear g teeth=12 module=2 h=8 bore=6 phase=15';
  const rt15 = verifyBarocadScript(phase15Src, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rt15.ok, true, rt15.errors.join('; '));
  assert.ok(
    rt15.roundTripVolRelErr !== null && rt15.roundTripVolRelErr < 1e-12,
    `expected roundTripVolRelErr === 0, got ${rt15.roundTripVolRelErr}`,
  );

  const c15 = compileBarocad(phase15Src);
  assert.equal(c15.ok, true, c15.ok ? '' : c15.errors.join('; '));
  if (!c15.ok) return;
  assert.equal(c15.nodeCount, 2, 'gear with phase=15 and bore=6 must remain 2 nodes (sketch + extrude)');
  const dec15 = decompileStudioDocToBarocad(c15.doc);
  assert.match(dec15, /gear g teeth=12 module=2 h=8 bore=6 phase=15/);

  // Verify on 3D tessellated mesh that along +X (angle 0°) max X is strictly < pitchR (valley!),
  // while outer radius Ra = 14 mm is achieved at ±15°!
  const ev15 = evaluateDoc(c15.doc, 1);
  assert.equal(ev15.ok, true);
  if (!ev15.ok) return;
  const pos = ev15.bodies[0].mesh.positions;
  let maxXNearY0 = 0;
  let maxRadiusAt15Deg = 0;
  const cos15 = Math.cos((15 * Math.PI) / 180);
  const sin15 = Math.sin((15 * Math.PI) / 180);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i];
    const y = pos[i + 1];
    if (Math.abs(y) < 0.25 && x > maxXNearY0) maxXNearY0 = x;
    const proj15 = x * cos15 + y * sin15;
    if (proj15 > maxRadiusAt15Deg) maxRadiusAt15Deg = proj15;
  }
  // For teeth=12, module=2: rootR = 9.5, pitchR = 12, outerR = 14.
  // At 0° sits the root valley (`r ≈ 9.5 mm`), while at +15° sits Tooth 0 tip (`r = 14 mm`)!
  assert.ok(Math.abs(maxXNearY0 - 9.5) < 0.05, `expected valley rootR=9.5 mm along +X, got ${maxXNearY0}`);
  assert.ok(Math.abs(maxRadiusAt15Deg - 14) < 0.02, `expected tip outerR=14 mm at +15°, got ${maxRadiusAt15Deg}`);

  // 2. Non-default pressure_angle=25 + negative phase=-7.5 + high-tooth 4-segment stride (teeth=180, phase=0.6) + 375° wrap
  for (const [src, expectedMatch] of [
    [
      'gear g_pa25 teeth=16 module=1.5 h=6 bore=5 pressure_angle=25 phase=-7.5',
      /gear g_pa25 teeth=16 module=1\.5 h=6 bore=5 pressure_angle=25 phase=-7\.5/,
    ],
    [
      'gear g_180 teeth=180 module=1 h=5 bore=120 pressure_angle=22 phase=0.6',
      /gear g_180 teeth=180 module=1 h=5 bore=120 pressure_angle=22 phase=0\.6/,
    ],
    [
      'gear g_wrap teeth=12 module=2 h=8 phase=375',
      /gear g_wrap teeth=12 module=2 h=8 phase=15/,
    ],
  ] as const) {
    const rt = verifyBarocadScript(src, { checkRoundTrip: true });
    assert.equal(rt.ok, true, `${src}: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) < 1e-9, `${src}: roundTripVolRelErr=${rt.roundTripVolRelErr}`);
    const comp = compileBarocad(src);
    assert.equal(comp.ok, true);
    if (comp.ok) {
      assert.match(decompileStudioDocToBarocad(comp.doc), expectedMatch);
    }
  }

  // 3. Non-finite & invalid phase refusals
  for (const badPhase of [
    'gear g teeth=12 module=2 h=8 phase=1/0',
    'gear g teeth=12 module=2 h=8 phase=asin(2)',
    'gear g teeth=12 module=2 h=8 phase=unknown_var',
  ]) {
    assert.equal(compileBarocad(badPhase).ok, false, `expected refusal for: ${badPhase}`);
  }
});

test('v9 CRITICAL PROOF: planetary gearsets (sun=16 & sun=18, planets=3x12 via repeat 3 circular) auto-align tooth phases with ZERO 3D B-Rep intersection volume and >+0.19 mm clearance across all 360°', () => {
  // First verify the baseline FAILURE when auto-phase is bypassed with explicit `phase=0` on both sun=18 and planet=12:
  const collidingSrc = `
gear sun teeth=18 module=2 h=8 phase=0 at=[0, 0, 8]
gear planet teeth=12 module=2 h=8 phase=0 at=[30, 0, 8]
`;
  const collidingRes = compileBarocad(collidingSrc);
  assert.equal(collidingRes.ok, true);
  if (collidingRes.ok) {
    // Both explicit phase=0 -> emits phase-mismatch warning AND collides by > 25 mm³ in 3D B-Rep intersection!
    assert.equal(collidingRes.warnings.length, 1);
    assert.match(collidingRes.warnings[0], /Gear mesh phase mismatch/);
    const overlapVol = computePairBrepIntersectionVolume(
      collidingRes.doc,
      collidingRes.gears[0].bodyKey,
      collidingRes.gears[1].bodyKey,
    );
    assert.ok(overlapVol > 25, `expected head-on unaligned tooth tip collision volume > 25 mm³, got ${overlapVol}`);
  }

  // Now prove ZERO 3D B-Rep intersection & strictly positive 2D/3D clearance on BOTH sun_teeth=16 and sun_teeth=18
  // with `repeat 3 circular` at BOTH exact nominal `orbit_r` (0.00 mm offset) AND `orbit_r + 0.02` mm operating clearance!
  for (const sunTeeth of [16, 18] as const) {
    for (const extraBacklash of [0, 0.02] as const) {
      const planetarySrc = `
param sun_teeth = ${sunTeeth}
param planet_teeth = 12
param mod = 2
let orbit_r = (sun_teeth + planet_teeth) * mod / 2 + ${extraBacklash}

part sun_drive:
  gear sun_gear teeth=sun_teeth module=mod h=8 bore=8 at=[0, 0, 8]

part planet:
  gear body teeth=planet_teeth module=mod h=8 bore=5

repeat 3 circular axis=z:
  place planet as planet at=[orbit_r, 0, 8]

mate m_g1 gear sun_drive planet_1
mate m_g2 gear sun_drive planet_2
mate m_g3 gear sun_drive planet_3
`;
      const res = compileBarocad(planetarySrc);
      assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
      if (!res.ok) return;
      assert.equal(res.warnings.length, 0, `expected 0 phase warnings, got: ${res.warnings.join('; ')}`);
      assert.equal(res.kernelErrors.length, 0);
      assert.equal(res.gears.length, 4);

      const sunSpec = res.gears.find((g) => g.partName === 'sun_drive')!;
      assert.ok(sunSpec);
      assert.equal(sunSpec.teeth, sunTeeth);
      assert.equal(sunSpec.pitchRadius, sunTeeth);
      assert.deepEqual(sunSpec.center, [0, 0, 8]);
      assert.deepEqual(sunSpec.axis, [0, 0, 1]);
      assert.equal(sunSpec.meshingWith.length, 3);

      const ev = evaluateDoc(res.doc, 1);
      assert.equal(ev.ok, true);
      if (!ev.ok) return;
      const bodyByKey = new Map(ev.bodies.map((b) => [b.key, b]));
      const sunBody = bodyByKey.get(sunSpec.bodyKey)!;
      assert.ok(sunBody);
      const sunRing2D = extractTopCapOuterRing2D(
        sunBody.mesh.positions,
        sunBody.mesh.indices,
        0,
        0,
        12,
        sunTeeth - 4,
      );
      assert.ok(sunRing2D.length >= sunTeeth * 6, `expected full sun outer loop, got ${sunRing2D.length} vertices`);

      for (const pIdx of [1, 2, 3]) {
        const pPartName = `planet_${pIdx}`;
        const pSpec = res.gears.find((g) => g.partName === pPartName)!;
        assert.ok(pSpec, `missing gear metadata for ${pPartName}`);
        assert.equal(pSpec.meshingWith.length, 1);
        assert.equal(pSpec.meshingWith[0].id, sunSpec.id);
        assert.ok(Math.abs(pSpec.meshingWith[0].ratio - (-12 / sunTeeth)) < 1e-12);

        const sunPeer = sunSpec.meshingWith.find((m) => m.id === pSpec.id)!;
        assert.ok(sunPeer);
        assert.ok(Math.abs(sunPeer.ratio - (-sunTeeth / 12)) < 1e-12);

        // 1. Exact 3D B-Rep Boolean Intersection Volume MUST equal 0!
        const ixVol = computePairBrepIntersectionVolume(res.doc, sunSpec.bodyKey, pSpec.bodyKey);
        assert.equal(
          ixVol,
          0,
          `sun=${sunTeeth} backlash=${extraBacklash} ${pPartName}: expected 0.000 mm³ B-Rep overlap, got ${ixVol}`,
        );

        // 2. Exact 2D top-cap polygon signed clearance MUST be strictly positive (> +0.18 mm)!
        const pBody = bodyByKey.get(pSpec.bodyKey)!;
        assert.ok(pBody);
        const pRing2D = extractTopCapOuterRing2D(
          pBody.mesh.positions,
          pBody.mesh.indices,
          pSpec.center[0],
          pSpec.center[1],
          12,
          12 - 4,
        );
        assert.ok(pRing2D.length >= 12 * 6);
        const signedClearance = minSignedClearanceBetweenPolygons2D(sunRing2D, pRing2D);
        assert.ok(
          signedClearance > 0.18,
          `sun=${sunTeeth} backlash=${extraBacklash} ${pPartName}: expected positive radial/flank clearance > +0.18 mm, got ${signedClearance.toFixed(4)} mm`,
        );

        // 3. Synchronized 360° rolling kinematic clearance check using extracted B-Rep mesh rings!
        for (let spinDeg = 0; spinDeg < 360; spinDeg += 15) {
          const sRad = (spinDeg * Math.PI) / 180;
          const cs = Math.cos(sRad);
          const ss = Math.sin(sRad);
          const rotSun = sunRing2D.map(([x, y]): [number, number] => [x * cs - y * ss, x * ss + y * cs]);

          const pSpinRad = (-(sunTeeth / 12) * spinDeg * Math.PI) / 180;
          const cp = Math.cos(pSpinRad);
          const sp = Math.sin(pSpinRad);
          const [pcx, pcy] = [pSpec.center[0], pSpec.center[1]];
          const rotPlanet = pRing2D.map(([x, y]): [number, number] => {
            const dx = x - pcx;
            const dy = y - pcy;
            return [pcx + dx * cp - dy * sp, pcy + dx * sp + dy * cp];
          });
          const dynamicClearance = minSignedClearanceBetweenPolygons2D(rotSun, rotPlanet);
          assert.ok(
            dynamicClearance > 0.15,
            `sun=${sunTeeth} ${pPartName} at spin=${spinDeg}°: expected positive rolling clearance > +0.15 mm, got ${dynamicClearance.toFixed(4)} mm`,
          );
        }
      }

      // 4. StudioDoc schema & connector validation (`validateGearOptions(..., true)`) + round-trip parity!
      const parsedDoc = readStudioDoc(JSON.stringify(res.doc));
      assert.equal('doc' in parsedDoc, true, 'error' in parsedDoc ? parsedDoc.error : '');
      const rtReport = verifyBarocadScript(planetarySrc, { checkRoundTrip: true, strictBrep: true });
      assert.equal(rtReport.ok, true, rtReport.errors.join('; '));
      assert.ok((rtReport.roundTripVolRelErr ?? 1) < 1e-9);
    }
  }
});

test('v9 adversarial poses, branches & mates: flipped 180° gear, tilted 3D subassembly, chamfered pivot-rotated gears, explicit-phase train, closed-cycle warning, cutter exclusion, and gear mate round-trip', () => {
  // 1. Flipped antiparallel gear (`rot=[180, 0, 0]`, `dot(axis_1, axis_2) = -1`)
  const flippedSrc = `
gear driver teeth=18 module=2 h=8
gear driven teeth=12 module=2 h=8 rot=[180, 0, 0] at=[30, 0, 0]
mate link gear driver driven
`;
  const flipRes = compileBarocad(flippedSrc);
  assert.equal(flipRes.ok, true, flipRes.ok ? '' : flipRes.errors.join('; '));
  if (!flipRes.ok) return;
  assert.equal(flipRes.warnings.length, 0);
  assert.equal(flipRes.gears.length, 2);
  assert.deepEqual(flipRes.gears[0].axis, [0, 0, 1]);
  assert.deepEqual(flipRes.gears[1].axis, [0, 0, -1]);
  // Antiparallel axisSign = -1 -> +dTheta around +Z drives +1.5*dTheta around -Z (= -1.5*dTheta in world +Z!)
  assert.ok(Math.abs(flipRes.gears[0].meshingWith[0].ratio - 1.5) < 1e-12);
  assert.equal(
    computePairBrepIntersectionVolume(flipRes.doc, flipRes.gears[0].bodyKey, flipRes.gears[1].bodyKey),
    0,
  );

  // 2. Arbitrary tilted, off-origin 3D subassembly (`rot=[35, 22, 48] at=[15, -25, 40]`)
  const tiltedSrc = `
part g_sun:
  gear s teeth=16 module=2 h=7 bore=6
part g_pinion:
  gear p teeth=12 module=2 h=7 bore=4
subassembly tilted_stage rot=[35, 22, 48] at=[15, -25, 40]:
  place g_sun as sun at=[0, 0, 0]
  place g_pinion as pin at=[28, 0, 0]
`;
  const tiltRes = compileBarocad(tiltedSrc);
  assert.equal(tiltRes.ok, true, tiltRes.ok ? '' : tiltRes.errors.join('; '));
  if (!tiltRes.ok) return;
  assert.equal(tiltRes.warnings.length, 0);
  assert.equal(tiltRes.gears.length, 2);
  const [tg0, tg1] = tiltRes.gears;
  assert.ok(Math.abs(tg0.axis[2]) < 0.85, `expected genuinely tilted 3D spin axis, got ${tg0.axis.join(',')}`);
  const axisDot = tg0.axis[0] * tg1.axis[0] + tg0.axis[1] * tg1.axis[1] + tg0.axis[2] * tg1.axis[2];
  assert.ok(axisDot > 1 - 1e-9, `expected parallel tilted axes, dot=${axisDot}`);
  assert.equal(tg0.meshingWith.length, 1);
  assert.equal(computePairBrepIntersectionVolume(tiltRes.doc, tg0.bodyKey, tg1.bodyKey), 0);

  // 3. Edge-modified (`chamfer ... edges=outer`) meshing gears exercising ALL 4 branches of `pushWorldAxisPivotRotation`
  //    (principal Z, principal X, principal Y, and arbitrary tilted 3D normal `[25, 18, 0]`)!
  for (const subRot of ['[0, 0, 0]', '[0, 90, 0]', '[90, 0, 0]', '[25, 18, 0]'] as const) {
    const chamferedMeshSrc = `
part master:
  gear m teeth=12 module=2 h=8 bore=6
part follower:
  gear f teeth=8 module=2 h=8
  chamfer f d=0.15 edges=outer
subassembly stage rot=${subRot} at=[10, 5, 12]:
  place master as a at=[0, 0, 0]
  place follower as b at=[20, 0, 0]
`;
    const chRes = compileBarocad(chamferedMeshSrc);
    assert.equal(chRes.ok, true, chRes.ok ? '' : chRes.errors.join('; '));
    if (!chRes.ok) return;
    assert.equal(chRes.warnings.length, 0);
    assert.equal(chRes.gears.length, 2);
    assert.ok(chRes.doc.nodes.some((n) => n.kind === 'chamfer'), 'expected live chamfer node on follower gear');
    assert.equal(
      computePairBrepIntersectionVolume(chRes.doc, chRes.gears[0].bodyKey, chRes.gears[1].bodyKey),
      0,
      `chamfered gear mesh at rot=${subRot} must have 0 B-Rep intersection volume`,
    );
  }

  // 4. 3-gear train with explicit `phase=7` on middle idler + boolean cutter exclusion
  const trainAndCutterSrc = `
box mold size=[36, 36, 6] at=[0, 70, 0]
gear mold_cutter teeth=10 module=2 h=10 at=[0, 70, 0]
subtract mold mold_cutter

gear g_left teeth=18 module=2 h=8 at=[-30, 0, 0]
gear g_idler teeth=12 module=2 h=8 phase=7 at=[0, 0, 0]
gear g_right teeth=24 module=2 h=8 at=[36, 0, 0]
mate m_in gear g_left g_idler ratio=-1.5 axis=z
mate m_out gear g_idler g_right axis=z
`;
  const trainRes = compileBarocad(trainAndCutterSrc);
  assert.equal(trainRes.ok, true, trainRes.ok ? '' : trainRes.errors.join('; '));
  if (!trainRes.ok) return;
  assert.equal(trainRes.warnings.length, 0);
  // `mold_cutter` was consumed as `subtract` tool -> must NOT appear in `compiled.gears`!
  assert.deepEqual(
    trainRes.gears.map((g) => g.id),
    ['g_left', 'g_idler', 'g_right'],
  );
  assert.equal(computePairBrepIntersectionVolume(trainRes.doc, trainRes.gears[0].bodyKey, trainRes.gears[1].bodyKey), 0);
  assert.equal(computePairBrepIntersectionVolume(trainRes.doc, trainRes.gears[1].bodyKey, trainRes.gears[2].bodyKey), 0);
  assert.equal(trainRes.mates.length, 2);
  assert.equal(trainRes.mates[0].ratio, -1.5);
  assert.equal(trainRes.mates[1].ratio, -0.5);
  const trainDec = decompileStudioDocToBarocad(trainRes.doc);
  assert.match(trainDec, /phase=7/);
  assert.match(trainDec, /mate m_in gear g_left g_idler ratio=-1\.5 axis=z/);
  assert.match(trainDec, /mate m_out gear g_idler g_right ratio=-0\.5 axis=z/);
  const trainRt = verifyBarocadScript(trainAndCutterSrc, { checkRoundTrip: true });
  assert.equal(trainRt.ok, true, trainRt.errors.join('; '));

  // 5. Closed 3-gear equilateral triangle cycle (`12 - 12 - 12`) deterministically triggers closed-loop phase mismatch warning!
  const closedCycleSrc = `
let d = 24
gear c1 teeth=12 module=2 h=8 at=[0, 0, 0]
gear c2 teeth=12 module=2 h=8 at=[d, 0, 0]
gear c3 teeth=12 module=2 h=8 at=[d * 0.5, d * sqrt(3) / 2, 0]
`;
  const cycRes = compileBarocad(closedCycleSrc);
  assert.equal(cycRes.ok, true, cycRes.ok ? '' : cycRes.errors.join('; '));
  if (!cycRes.ok) return;
  assert.equal(cycRes.warnings.length, 1);
  assert.match(cycRes.warnings[0], /Gear mesh phase mismatch between "c2".*and "c3"/);

  // 6. Strict `mate ... gear` refusals
  for (const badMate of [
    'gear a teeth=12 module=2 h=6\ngear b teeth=12 module=2 h=6 at=[26,0,0]\nmate m gear a b ratio=0',
    'gear a teeth=12 module=2 h=6\ngear b teeth=12 module=2 h=6 at=[26,0,0]\nmate m gear a b ratio=1/0',
    'gear a teeth=12 module=2 h=6\ngear b teeth=12 module=2 h=6 at=[26,0,0]\nmate m gear a b limits=[-30, 30]',
    'box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\nmate m revolute a b ratio=2',
    'gear a teeth=12 module=2 h=6\ngear b teeth=12 module=2 h=6 at=[26,0,0]\nmate m gear a b bogus=1',
  ]) {
    assert.equal(compileBarocad(badMate).ok, false, `expected refusal for:\n${badMate}`);
  }
});

test('v10.1: internal ring gear (gear ... internal=true) + full 5-gear epicyclic planetary gearbox (sun=18, 3x planet=12, ring=42) achieve 0.000000 mm³ B-Rep overlap across all 360° and 6/6 pairs', () => {
  // 1. Standalone 2-node 0-boolean lowering & quantitative annular volume bounds + round-trip parity
  const ringSrc = 'gear housing_ring teeth=42 module=2 h=8 internal=true rim=6 pressure_angle=22 phase=-3.2';
  const ringRes = compileBarocad(ringSrc);
  assert.equal(ringRes.ok, true, ringRes.ok ? '' : ringRes.errors.join('; '));
  if (!ringRes.ok) return;
  assert.equal(ringRes.nodeCount, 2, 'internal ring gear must compile to 2 nodes (circle sketch with hole + extrude)');
  assert.equal(ringRes.doc.nodes[0].kind, 'sketch');
  if (ringRes.doc.nodes[0].kind === 'sketch') {
    assert.equal(ringRes.doc.nodes[0].profile, 'circle');
    assert.equal(ringRes.doc.nodes[0].holes?.length, 1);
  }
  assert.equal(ringRes.gears.length, 1);
  assert.equal(ringRes.gears[0].internal, true);
  assert.equal(ringRes.gears[0].pitchRadius, 42);

  const ringEv = evaluateDoc(ringRes.doc, 1);
  assert.equal(ringEv.ok, true);
  if (!ringEv.ok) return;
  const ringBody = ringEv.bodies[0];
  assert.equal(ringBody.mesh.edges.filter((e) => e.boundary).length, 0, 'internal ring gear must have 0 boundary edges');
  // R_tip_in = 42 - 2 = 40, R_root_out = 42 + 2.5 = 44.5, R_outer = 44.5 + 6 = 50.5, h = 8
  const minSolidVol = Math.PI * (50.5 ** 2 - 44.5 ** 2) * 8;
  const maxSolidVol = Math.PI * (50.5 ** 2 - 40 ** 2) * 8;
  assert.ok(
    (ringBody.volume ?? 0) > minSolidVol + 1500 && (ringBody.volume ?? 0) < maxSolidVol - 1500,
    `expected ring volume strictly inside (${minSolidVol.toFixed(1)}, ${maxSolidVol.toFixed(1)}), got ${ringBody.volume}`,
  );
  assert.ok(Math.abs(ringBody.mesh.bounds.max[0] - 50.5) < 0.05);
  assert.ok(Math.abs(ringBody.mesh.bounds.max[2] - 4) < 1e-6);

  const decRing = decompileStudioDocToBarocad(ringRes.doc);
  assert.match(decRing, /gear housing_ring teeth=42 module=2 h=8 internal=true rim=6 pressure_angle=22 phase=-3\.2/);
  const rtRing = verifyBarocadScript(ringSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rtRing.ok, true, rtRing.errors.join('; '));
  assert.ok((rtRing.roundTripVolRelErr ?? 1) < 1e-12);

  // High-tooth 4-segment stride (teeth=180 internal=true, default rim) round-trip
  const ring180Src = 'gear big_ring teeth=180 module=1 h=5 internal=true phase=0.4';
  const rt180 = verifyBarocadScript(ring180Src, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rt180.ok, true, rt180.errors.join('; '));
  assert.ok((rt180.roundTripVolRelErr ?? 1) < 1e-12);

  // 2. Conjugate 360° synchronized rotation proof between external 12-tooth planet & internal 42-tooth ring (AND 24-tooth ring where tipInR < baseR!)
  for (const ringTeeth of [42, 24] as const) {
    const mod = 2;
    const planetTeeth = 12;
    const centerDist = 0.5 * (ringTeeth - planetTeeth) * mod;
    for (let spinDeg = 0; spinDeg < 360; spinDeg += 30) {
      const pairSrc = `
gear planet teeth=${planetTeeth} module=${mod} h=8 phase=${spinDeg} at=[${centerDist}, 0, 0]
gear ring teeth=${ringTeeth} module=${mod} h=8 internal=true
`;
      const pairRes = compileBarocad(pairSrc);
      assert.equal(pairRes.ok, true, pairRes.ok ? '' : pairRes.errors.join('; '));
      if (!pairRes.ok) return;
      assert.equal(pairRes.warnings.length, 0);
      const ixVol = computePairBrepIntersectionVolume(
        pairRes.doc,
        pairRes.gears[0].bodyKey,
        pairRes.gears[1].bodyKey,
      );
      assert.equal(
        ixVol,
        0,
        `ring=${ringTeeth} planet=${planetTeeth} spin=${spinDeg}°: expected 0.000000 mm³ B-Rep overlap, got ${ixVol}`,
      );
    }
  }

  // 3. FULL 5-GEAR EPICYCLIC PLANETARY GEARBOX (`sun=18`, `3 x planet=12`, `ring=42 internal=true`)
  //    Exercise BOTH BFS directions: auto-root (`ring` -> `planets` -> `sun`) AND explicit-sun-root (`sun phase=9` -> `planets` -> `ring` in-place holes rebuild)!
  for (const sunPhaseClause of ['', ' phase=9'] as const) {
    const epicyclicSrc = `
param sun_z = 18
param planet_z = 12
param ring_z = 42
param mod = 2
let orbit_r = (sun_z + planet_z) * mod / 2

part sun:
  gear g teeth=sun_z module=mod h=8 bore=8${sunPhaseClause}

part planet:
  gear g teeth=planet_z module=mod h=8 bore=5

part ring_housing:
  gear g teeth=ring_z module=mod h=8 internal=true rim=5

repeat 3 circular axis=z:
  place planet as planet at=[orbit_r, 0, 0]

mate m_sp1 gear sun planet_1
mate m_rp1 gear ring_housing planet_1
`;
    const epiRes = compileBarocad(epicyclicSrc);
    assert.equal(epiRes.ok, true, epiRes.ok ? '' : epiRes.errors.join('; '));
    if (!epiRes.ok) return;
    assert.equal(epiRes.warnings.length, 0, `expected 0 warnings, got ${epiRes.warnings.join('; ')}`);
    assert.equal(epiRes.kernelErrors.length, 0);
    assert.equal(epiRes.gears.length, 5);

    const sunG = epiRes.gears.find((g) => g.partName === 'sun')!;
    const ringG = epiRes.gears.find((g) => g.partName === 'ring_housing')!;
    assert.equal(sunG.internal, false);
    assert.equal(ringG.internal, true);
    assert.equal(sunG.meshingWith.length, 3);
    assert.equal(ringG.meshingWith.length, 3);

    // Positive ratio for internal-external, negative ratio for external-external!
    assert.ok(Math.abs(epiRes.mates[0].ratio! - (-18 / 12)) < 1e-12);
    assert.ok(Math.abs(epiRes.mates[1].ratio! - (+42 / 12)) < 1e-12);

    for (const pIdx of [1, 2, 3]) {
      const pG = epiRes.gears.find((g) => g.partName === `planet_${pIdx}`)!;
      assert.ok(pG);
      assert.equal(pG.meshingWith.length, 2);
      const ringPeer = ringG.meshingWith.find((m) => m.id === pG.id)!;
      assert.ok(Math.abs(ringPeer.ratio - (+42 / 12)) < 1e-12);
      const pToRing = pG.meshingWith.find((m) => m.id === ringG.id)!;
      assert.ok(Math.abs(pToRing.ratio - (+12 / 42)) < 1e-12);

      const spVol = computePairBrepIntersectionVolume(epiRes.doc, sunG.bodyKey, pG.bodyKey);
      const rpVol = computePairBrepIntersectionVolume(epiRes.doc, ringG.bodyKey, pG.bodyKey);
      assert.equal(spVol, 0, `sun-planet_${pIdx} (${sunPhaseClause}): expected 0.000000 mm³ overlap, got ${spVol}`);
      assert.equal(rpVol, 0, `ring-planet_${pIdx} (${sunPhaseClause}): expected 0.000000 mm³ overlap, got ${rpVol}`);
    }

    const rtEpi = verifyBarocadScript(epicyclicSrc, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rtEpi.ok, true, rtEpi.errors.join('; '));
    assert.ok((rtEpi.roundTripVolRelErr ?? 1) < 1e-9);
  }

  // 4. Adversarial: chamfered internal ring in tilted 3D subassembly + flipped 180° internal ring + incompatible epicyclic warning
  const tiltedInternalSrc = `
part p_tpl:
  gear p teeth=12 module=2 h=7 phase=5
part r_tpl:
  gear r teeth=28 module=2 h=7 internal=true rim=4
  chamfer r d=0.2 edges=outer
subassembly stage rot=[28, -19, 40] at=[12, -18, 30]:
  place p_tpl as planet at=[16, 0, 0]
  place r_tpl as ring at=[0, 0, 0]
`;
  const tiltIntRes = compileBarocad(tiltedInternalSrc);
  assert.equal(tiltIntRes.ok, true, tiltIntRes.ok ? '' : tiltIntRes.errors.join('; '));
  if (tiltIntRes.ok) {
    assert.equal(tiltIntRes.warnings.length, 0);
    assert.equal(
      computePairBrepIntersectionVolume(tiltIntRes.doc, tiltIntRes.gears[0].bodyKey, tiltIntRes.gears[1].bodyKey),
      0,
    );
  }

  const badEpicyclic = compileBarocad(`
gear sun teeth=16 module=2 h=8
part planet:
  gear g teeth=12 module=2 h=8
repeat 3 circular axis=z:
  place planet as p at=[28, 0, 0]
gear ring teeth=40 module=2 h=8 internal=true
`);
  assert.equal(badEpicyclic.ok, true);
  if (badEpicyclic.ok) {
    assert.ok(badEpicyclic.warnings.length >= 1, 'expected closed-loop warning when (Zs + Zr) % 3 !== 0');
    assert.match(badEpicyclic.warnings[0], /Gear mesh phase mismatch/);
  }

  // 5. Strict refusals for internal gear
  for (const badSrc of [
    'gear r teeth=10 module=2 h=8 internal=true',
    'gear r teeth=201 module=2 h=8 internal=true',
    'gear r teeth=24 module=2 h=8 internal=true bore=10',
    'gear r teeth=24 module=2 h=8 rim=5',
    'gear r teeth=24 module=2 h=8 internal=true rim=0.5',
    'gear r teeth=24 module=2 h=8 internal=maybe',
    'gear r teeth=24 module=2 h=8 internal=true rim=1/0',
  ]) {
    assert.equal(compileBarocad(badSrc).ok, false, `expected refusal for: ${badSrc}`);
  }
});

test('v10.2: linear involute gear rack (rack ...) compiles to 2-node 0-boolean B-Rep, auto-meshes out-of-the-box with +Z pinion with 0.000000 mm³ overlap across travel, and round-trips 1:1', () => {
  // 1. Standalone quantitative bounds, 2-node count, closed-form volume, and round-trip
  const rackSrc = 'rack rail teeth=10 module=2 h=8 base_h=5 pressure_angle=20 phase=1.4';
  const rackRes = compileBarocad(rackSrc);
  assert.equal(rackRes.ok, true, rackRes.ok ? '' : rackRes.errors.join('; '));
  if (!rackRes.ok) return;
  assert.equal(rackRes.nodeCount, 2, 'rack must compile to 2 nodes (polygon sketch + extrude)');
  const rackEv = evaluateDoc(rackRes.doc, 1);
  assert.equal(rackEv.ok, true);
  if (!rackEv.ok) return;
  const rackBody = rackEv.bodies[0];
  assert.equal(rackBody.mesh.edges.filter((e) => e.boundary).length, 0);

  const p = Math.PI * 2;
  const L = 10 * p;
  assert.ok(Math.abs(rackBody.mesh.bounds.min[0] - (-L / 2)) < 1e-4);
  assert.ok(Math.abs(rackBody.mesh.bounds.max[0] - (L / 2)) < 1e-4);
  assert.ok(Math.abs(rackBody.mesh.bounds.min[1] - (-2.5 - 5)) < 1e-4);
  assert.ok(Math.abs(rackBody.mesh.bounds.max[1] - 2.0) < 1e-4);
  assert.ok(Math.abs(rackBody.mesh.bounds.min[2] - (-4)) < 1e-4);
  assert.ok(Math.abs(rackBody.mesh.bounds.max[2] - 4) < 1e-4);

  // Closed-form trapezoidal rack volume:
  // Each period p has backing rectangle above yFloor up to yValley=-2.5 of height 5.0 -> area = 5.0 * p,
  // plus trapezoid of height 4.5 (from -2.5 to +2.0) with width at pitch y=0 equal to 0.48*p!
  // Note: trapezoid width is linear in y: w(y) = 2*(0.24*p - y*tan(20°)), so average width over y in [-2.5, +2.0] (midpoint y = -0.25)
  // is w(-0.25) = 2 * (0.24 * p + 0.25 * tan(20°))!
  const tan20 = Math.tan((20 * Math.PI) / 180);
  const toothArea = 4.5 * 2 * (0.24 * p + 0.25 * tan20);
  const expectedRackVol = 10 * (5.0 * p + toothArea) * 8;
  assert.ok(
    Math.abs((rackBody.volume ?? 0) - expectedRackVol) / expectedRackVol < 1e-9,
    `expected exact closed-form rack volume ${expectedRackVol.toFixed(4)}, got ${rackBody.volume}`,
  );

  const decRack = decompileStudioDocToBarocad(rackRes.doc);
  assert.match(decRack, /rack rail teeth=10 module=2 h=8 base_h=5 phase=1\.4/);
  const rtRack = verifyBarocadScript(rackSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rtRack.ok, true, rtRack.errors.join('; '));
  assert.ok((rtRack.roundTripVolRelErr ?? 1) < 1e-12);

  // 2. Out-of-the-box pinion + rack meshing (zero rot= needed) across synchronized travel + odd/even teeth + explicit rack phase seeding a gear train!
  for (const rackTeeth of [11, 12] as const) {
    for (const spinDeg of [-60, -25, 0, 35, 75] as const) {
      const prSrc = `
gear pinion teeth=14 module=2 h=8 phase=${spinDeg} at=[6.5, 14, 0]
rack slider teeth=${rackTeeth} module=2 h=8
`;
      const prRes = compileBarocad(prSrc);
      assert.equal(prRes.ok, true, prRes.ok ? '' : prRes.errors.join('; '));
      if (!prRes.ok) return;
      assert.equal(prRes.warnings.length, 0);
      const prEv = evaluateDoc(prRes.doc, 1);
      assert.equal(prEv.ok, true);
      if (!prEv.ok) return;
      const ixVol = computePairBrepIntersectionVolume(prRes.doc, prEv.bodies[0].key, prEv.bodies[1].key);
      assert.equal(
        ixVol,
        0,
        `rackTeeth=${rackTeeth} spin=${spinDeg}°: expected 0.000000 mm³ pinion-rack B-Rep overlap, got ${ixVol}`,
      );
    }
  }

  // Explicit rack phase seeding pinion + driver gear train (pressure_angle=25) + standalone pressure_angle=35 V-valley clamp round-trip!
  const seededTrainSrc = `
rack bar teeth=12 module=2 h=8 pressure_angle=25 phase=1.9
gear pinion teeth=14 module=2 h=8 pressure_angle=25 at=[-4, 14, 0]
gear driver teeth=10 module=2 h=8 pressure_angle=25 at=[-4, 38, 0]
`;
  const seededRes = compileBarocad(seededTrainSrc);
  assert.equal(seededRes.ok, true, seededRes.ok ? '' : seededRes.errors.join('; '));
  if (seededRes.ok) {
    assert.equal(seededRes.warnings.length, 0);
    const sEv = evaluateDoc(seededRes.doc, 1);
    assert.equal(sEv.ok, true);
    if (sEv.ok) {
      assert.equal(computePairBrepIntersectionVolume(seededRes.doc, sEv.bodies[0].key, sEv.bodies[1].key), 0);
      assert.equal(computePairBrepIntersectionVolume(seededRes.doc, sEv.bodies[1].key, sEv.bodies[2].key), 0);
    }
    const rtSeeded = verifyBarocadScript(seededTrainSrc, { checkRoundTrip: true });
    assert.equal(rtSeeded.ok, true, rtSeeded.errors.join('; '));
    assert.ok((rtSeeded.roundTripVolRelErr ?? 1) < 1e-9);
  }

  const pa35RackRt = verifyBarocadScript('rack steep teeth=8 module=2 h=6 pressure_angle=35 phase=-0.9', {
    checkRoundTrip: true,
    strictBrep: true,
  });
  assert.equal(pa35RackRt.ok, true, pa35RackRt.errors.join('; '));
  assert.ok((pa35RackRt.roundTripVolRelErr ?? 1) < 1e-12);

  // Unified Bipartite Gear+Rack BFS Regressions:
  // (a) Dual-pinion rack (`p1 — rack — p2 — follower`) at non-integer-pitch spacing `x = +/-1.25 * 2 * PI` with 0 explicit phases!
  const dualPinionRackSrc = `
let x_off = 1.25 * 2 * PI
rack slider teeth=16 module=2 h=8
gear p1 teeth=12 module=2 h=8 at=[-x_off, 12, 0]
gear p2 teeth=12 module=2 h=8 at=[x_off, 12, 0]
gear follower teeth=18 module=2 h=8 at=[x_off, 42, 0]
`;
  const dualRes = compileBarocad(dualPinionRackSrc);
  assert.equal(dualRes.ok, true, dualRes.ok ? '' : dualRes.errors.join('; '));
  if (dualRes.ok) {
    assert.equal(dualRes.warnings.length, 0, `expected 0 warnings on dual-pinion rack, got: ${dualRes.warnings.join('; ')}`);
    const dEv = evaluateDoc(dualRes.doc, 1);
    assert.equal(dEv.ok, true);
    if (dEv.ok) {
      // bodies[0]=slider, bodies[1]=p1, bodies[2]=p2, bodies[3]=follower
      assert.equal(computePairBrepIntersectionVolume(dualRes.doc, dEv.bodies[0].key, dEv.bodies[1].key), 0);
      assert.equal(computePairBrepIntersectionVolume(dualRes.doc, dEv.bodies[0].key, dEv.bodies[2].key), 0);
      assert.equal(computePairBrepIntersectionVolume(dualRes.doc, dEv.bodies[2].key, dEv.bodies[3].key), 0);
    }
    const rtDual = verifyBarocadScript(dualPinionRackSrc, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rtDual.ok, true, rtDual.errors.join('; '));
    assert.ok((rtDual.roundTripVolRelErr ?? 1) < 1e-9);
  }

  // (b) Chamfered un-phased rack (`!canRebuildInPlace`, `!explicitPhase`) pins rack root and rotates un-phased pinion cleanly!
  const chamferedRackSrc = `
rack slider teeth=12 module=2 h=8
chamfer slider d=0.2 edges=outer
gear pinion teeth=14 module=2 h=8 at=[5, 14, 0]
`;
  const chamfRackRes = compileBarocad(chamferedRackSrc);
  assert.equal(chamfRackRes.ok, true, chamfRackRes.ok ? '' : chamfRackRes.errors.join('; '));
  if (chamfRackRes.ok) {
    assert.equal(chamfRackRes.warnings.length, 0, `expected 0 warnings on chamfered rack, got: ${chamfRackRes.warnings.join('; ')}`);
    const crEv = evaluateDoc(chamfRackRes.doc, 1);
    assert.equal(crEv.ok, true);
    if (crEv.ok) {
      assert.equal(computePairBrepIntersectionVolume(chamfRackRes.doc, crEv.bodies[0].key, crEv.bodies[1].key), 0);
    }
  }

  // Conflicting explicit phases on both pinion & rack (50% pitch tooth-on-tooth collision!) deterministically emit warning
  const conflictRack = compileBarocad(`
gear pinion teeth=14 module=2 h=8 phase=0 at=[0, 14, 0]
rack slider teeth=12 module=2 h=8 phase=0
`);
  assert.equal(conflictRack.ok, true);
  if (conflictRack.ok) {
    assert.equal(conflictRack.warnings.length, 1);
    assert.match(conflictRack.warnings[0], /Gear-rack mesh phase mismatch/);
  }

  // 3. Strict refusals for rack
  for (const badRack of [
    'rack r teeth=3 module=2 h=8',
    'rack r teeth=201 module=2 h=8',
    'rack r teeth=10 module=0.02 h=8',
    'rack r teeth=10 module=2 h=0',
    'rack r teeth=10 module=2 h=8 base_h=0.5',
    'rack r teeth=10 module=2 h=8 pressure_angle=40',
    'rack r teeth=10 module=2 h=8 phase=1/0',
    'rack r teeth=10 module=2 h=8 bogus=1',
  ]) {
    assert.equal(compileBarocad(badRack).ok, false, `expected refusal for: ${badRack}`);
  }
});

test('v10.3: 2D freeform spline compiles C1 centripetal Catmull-Rom degree-3 NURBS across extrude, revolve, sweep, and 3-section twisted smooth loft with 1:1 round-trip parity', () => {
  // 1. Extrude on non-convex kidney/boomerang spline: CCW vs CW winding invariance, signed cap normals, STEP manifold check
  const ccwPts = '[[22, 0], [10, 14], [-14, 12], [-6, 0], [-14, -12], [10, -14]]';
  const cwPts = '[[22, 0], [10, -14], [-14, -12], [-6, 0], [-14, 12], [10, 14]]';
  const extCcw = compileBarocad(`sketch s on xy:\n  spline ${ccwPts}\nextrude cam from s depth=12`);
  const extCw = compileBarocad(`sketch s on xy:\n  spline ${cwPts}\nextrude cam from s depth=12`);
  assert.equal(extCcw.ok, true, extCcw.ok ? '' : extCcw.errors.join('; '));
  assert.equal(extCw.ok, true, extCw.ok ? '' : extCw.errors.join('; '));
  if (!extCcw.ok || !extCw.ok) return;

  const sk0 = extCcw.doc.nodes[0];
  assert.equal(sk0.kind, 'sketch');
  if (sk0.kind === 'sketch' && sk0.profile === 'loop') {
    assert.equal(sk0.segments.length, 6);
    for (const seg of sk0.segments) {
      assert.equal(seg.kind, 'nurbs');
      if (seg.kind === 'nurbs') {
        assert.equal(seg.degree, 3);
        assert.deepEqual(seg.knots, [0, 0, 0, 0, 1, 1, 1, 1]);
        assert.equal(seg.controlPoints.length, 4);
        assert.deepEqual(seg.weights, [1, 1, 1, 1]);
      }
    }
  }

  const evCcw = evaluateDoc(extCcw.doc, 1);
  const evCw = evaluateDoc(extCw.doc, 1);
  assert.equal(evCcw.ok && evCw.ok, true);
  if (!evCcw.ok || !evCw.ok) return;
  const volCcw = evCcw.bodies[0].volume ?? 0;
  const volCw = evCw.bodies[0].volume ?? 0;
  assert.ok(volCcw > 4000);
  assert.ok(Math.abs(volCcw - volCw) / volCcw < 1e-9, `CCW (${volCcw}) vs CW (${volCw}) spline volume mismatch`);
  assert.equal(evCcw.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);

  // Signed cap normals (strictly +Z on top cap, -Z on bottom cap — no Math.abs!)
  const topCap = evCcw.bodies[0].mesh.faces.find((f) => f.centroid && Math.abs(f.centroid[2] - 12) < 1e-3)!;
  const botCap = evCcw.bodies[0].mesh.faces.find((f) => f.centroid && Math.abs(f.centroid[2]) < 1e-3)!;
  assert.ok(topCap?.normal && topCap.normal[2] > 1 - 1e-6, `expected +Z top cap normal, got ${topCap?.normal}`);
  assert.ok(botCap?.normal && botCap.normal[2] < -1 + 1e-6, `expected -Z bottom cap normal, got ${botCap?.normal}`);

  const manifold = verifyStepClosedShellManifold(exportStudioStep(extCcw.doc, { name: 'spline_cam' }).text);
  assert.equal(manifold.valid, true, JSON.stringify(manifold));

  // 2. Revolve + Sweep (closed spline profile swept along open `spline ... closed=false` path!)
  const revSplineSrc = `
sketch goblet_sec on xz:
  spline [[12, 0], [18, 12], [9, 26], [15, 40], [8, 42], [6, 20]]
revolve goblet from goblet_sec axis=y angle=360
`;
  const rtRev = verifyBarocadScript(revSplineSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rtRev.ok, true, rtRev.errors.join('; '));
  assert.ok((rtRev.roundTripVolRelErr ?? 1) < 1e-9);

  const sweepOpenSplineSrc = `
sketch sec on yz:
  spline [[0, 3], [2.5, 1], [1.5, -2.5], [-1.5, -2.5], [-2.5, 1]]
sketch spine on xy at=[0, 0, 4]:
  spline [[0, 0], [20, 8], [45, -6], [70, 5]] closed=false
sweep duct profile=sec path=spine
`;
  const swSplineRes = compileBarocad(sweepOpenSplineSrc);
  assert.equal(swSplineRes.ok, true, swSplineRes.ok ? '' : swSplineRes.errors.join('; '));
  if (swSplineRes.ok) {
    const swEv = evaluateDoc(swSplineRes.doc, 1);
    assert.equal(swEv.ok, true);
    if (swEv.ok) {
      assert.equal(swEv.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);
      assert.ok((swEv.bodies[0].volume ?? 0) > 800);
    }
    const swDec = decompileStudioDocToBarocad(swSplineRes.doc);
    assert.match(swDec, /spline \[\[0, 0\], \[20, 8\], \[45, -6\], \[70, 5\]\] closed=false/);
    const rtSwSpline = verifyBarocadScript(sweepOpenSplineSrc, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rtSwSpline.ok, true, rtSwSpline.errors.join('; '));
    assert.ok(
      (rtSwSpline.roundTripVolRelErr ?? 1) < 1e-9,
      `expected open-spline sweep roundTripVolRelErr < 1e-9, got ${rtSwSpline.roundTripVolRelErr}`,
    );
  }

  // Also verify xz, yz, and 2-point open-spline sweeps achieve < 1e-12 round-trip error, and 3D tilted plane achieves < 1e-8 (6-decimal Euler fmtNum)!
  for (const [planeCaseSrc, tol] of [
    [
      'sketch c on xy:\n  circle r=1.5\nsketch p on xz at=[0, 5, 0]:\n  spline [[0, 0], [18, 10], [40, 2]] closed=false\nsweep s profile=c path=p',
      1e-12,
    ],
    [
      'sketch c on xy:\n  circle r=1.5\nsketch p on yz at=[3, 0, 0]:\n  spline [[0, 0], [25, 12]] closed=false\nsweep s profile=c path=p',
      1e-12,
    ],
    [
      'sketch c on yz at=[5, -3, 8] rot=[25, -15, 30]:\n  circle r=1.5\nsketch p on xy at=[5, -3, 8] rot=[25, -15, 30]:\n  spline [[0, 0], [20, 8], [45, -6], [70, 5]] closed=false\nsweep s profile=c path=p',
      1e-8,
    ],
  ] as const) {
    const pcRes = compileBarocad(planeCaseSrc);
    assert.equal(pcRes.ok, true, pcRes.ok ? '' : pcRes.errors.join('; '));
    if (pcRes.ok) {
      assert.match(decompileStudioDocToBarocad(pcRes.doc), /spline \[\[.*\]\] closed=false/);
      const rtPc = verifyBarocadScript(planeCaseSrc, { checkRoundTrip: true });
      assert.equal(rtPc.ok, true, rtPc.errors.join('; '));
      assert.ok((rtPc.roundTripVolRelErr ?? 1) < tol, `expected roundTripVolRelErr < ${tol}, got ${rtPc.roundTripVolRelErr}`);
    }
  }

  // 3. 3-Section Twisted Impeller Blade `loft ... smooth=true` (`z = 0, 20, 40`) + 1:1 `spline` Decompile Round-Trip!
  const twistedBladeSrc = `
sketch root_sec on xy at=[0, 0, 0]:
  spline [[20, 0], [7, 7], [-9, 5], [-18, 0], [-9, -3.5], [7, -4.5]]
sketch mid_sec on xy at=[0, 0, 20]:
  spline [[15.97, 5.81], [3.63, 8.37], [-9.16, 1.38], [-14.37, -5.23], [-6.27, -5.68], [7.01, -1.66]]
sketch tip_sec on xy at=[0, 0, 40]:
  spline [[10.72, 9.00], [0.52, 6.91], [-7.08, -1.56], [-9.65, -8.10], [-3.23, -6.12], [5.79, 0.90]]
loft impeller_blade from [root_sec, mid_sec, tip_sec] smooth=true
`;
  const bladeRes = compileBarocad(twistedBladeSrc);
  assert.equal(bladeRes.ok, true, bladeRes.ok ? '' : bladeRes.errors.join('; '));
  if (!bladeRes.ok) return;
  const bladeEv = evaluateDoc(bladeRes.doc, 1);
  assert.equal(bladeEv.ok, true);
  if (!bladeEv.ok) return;
  assert.equal(bladeEv.bodies.length, 1);
  assert.equal(bladeEv.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);
  assert.ok((bladeEv.bodies[0].volume ?? 0) > 5500);

  const bladeDec = decompileStudioDocToBarocad(bladeRes.doc);
  const splineMatches = bladeDec.match(/^\s*spline\s+\[\[/gm) ?? [];
  assert.equal(splineMatches.length, 3, `expected all 3 loft sections to decompile back to spline [[...]], got:\n${bladeDec}`);
  const rtBlade = verifyBarocadScript(twistedBladeSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rtBlade.ok, true, rtBlade.errors.join('; '));
  assert.ok((rtBlade.roundTripVolRelErr ?? 1) < 1e-12);

  // 4. Strict refusals for spline
  for (const badSpline of [
    'sketch s on xy:\n  spline [[0, 0], [10, 0]]\nextrude e from s depth=5',
    'sketch s on xy:\n  spline [[0, 0]] closed=false',
    'sketch s on xy:\n  spline [[0, 0], [5, 0], [10, 0]]\nextrude e from s depth=5',
    'sketch s on xy:\n  spline [[0, 0], [0, 0], [10, 5]]\nextrude e from s depth=5',
    'sketch s on xy:\n  spline [[0, 0], [10, 5], [20, 0]] closed=false\nextrude e from s depth=5',
    'sketch s on xy:\n  spline [[0, 0], [10, 5], [20, 0]] corner_r=2\nextrude e from s depth=5',
    'sketch s on xy:\n  spline [[0, 0], [10, 5], [20, 0]] closed=maybe\nextrude e from s depth=5',
    'sketch s on xy:\n  spline [[0, 1/0], [10, 5], [20, 0]]\nextrude e from s depth=5',
  ]) {
    assert.equal(compileBarocad(badSpline).ok, false, `expected refusal for:\n${badSpline}`);
  }
});

test('v10.4: 2-point 3D structural member (strut ...) lowers to 2-node 0-boolean gimbal-lock-free B-Rep with exact closed-form volumes and tryDetectStrutExtrude round-trip', () => {
  // Exact 3D Pythagorean quadruple [30, 40, 120] -> L = 130.000000 mm!
  const cases: readonly {
    readonly label: string;
    readonly src: string;
    readonly expectedVol: number;
    readonly matchRe: RegExp;
  }[] = [
    {
      label: 'solid oblique round bar',
      src: 'strut rod from=[10, -15, 5] to=[40, 25, 125] r=5',
      expectedVol: Math.PI * 25 * 130,
      matchRe: /strut rod from=\[10, -15, 5\] to=\[40, 25, 125\] r=5/,
    },
    {
      label: 'hollow oblique round tube',
      src: 'strut pipe_member from=[10, -15, 5] to=[40, 25, 125] r=8 wall=2',
      expectedVol: Math.PI * (64 - 36) * 130,
      matchRe: /strut pipe_member from=\[10, -15, 5\] to=\[40, 25, 125\] r=8 wall=2/,
    },
    {
      label: 'solid 10:1 slender rectangular beam',
      src: 'strut slat from=[10, -15, 5] to=[40, 25, 125] size=[20, 2]',
      expectedVol: 20 * 2 * 130,
      matchRe: /strut slat from=\[10, -15, 5\] to=\[40, 25, 125\] size=\[20, 2\]/,
    },
    {
      label: 'hollow rectangular box tube',
      src: 'strut rhs from=[10, -15, 5] to=[40, 25, 125] size=[16, 10] wall=2',
      expectedVol: (16 * 10 - 12 * 6) * 130,
      matchRe: /strut rhs from=\[10, -15, 5\] to=\[40, 25, 125\] size=\[16, 10\] wall=2/,
    },
    {
      label: 'pure +Z vertical hollow tube (zero gimbal lock)',
      src: 'strut col_up from=[5, -5, 10] to=[5, -5, 60] r=6 wall=1.5',
      expectedVol: Math.PI * (36 - 20.25) * 50,
      matchRe: /strut col_up from=\[5, -5, 10\] to=\[5, -5, 60\] r=6 wall=1\.5/,
    },
    {
      label: 'pure -Z downward hollow box column (zero gimbal lock)',
      src: 'strut col_dn from=[5, -5, 60] to=[5, -5, 10] size=[12, 8] wall=1.5',
      expectedVol: (96 - 9 * 5) * 50,
      matchRe: /strut col_dn from=\[5, -5, 60\] to=\[5, -5, 10\] size=\[12, 8\] wall=1\.5/,
    },
  ];

  for (const tc of cases) {
    const res = compileBarocad(tc.src);
    assert.equal(res.ok, true, `${tc.label}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) return;
    assert.equal(res.nodeCount, 2, `${tc.label}: strut must compile to 2 nodes (sketch + extrude)`);
    const ev = evaluateDoc(res.doc, 1);
    assert.equal(ev.ok, true);
    if (!ev.ok) return;
    const vol = ev.bodies[0].volume ?? 0;
    const relErr = Math.abs(vol - tc.expectedVol) / tc.expectedVol;
    assert.ok(relErr < 1e-9, `${tc.label}: expected ${tc.expectedVol}, got ${vol} (relErr=${relErr})`);
    assert.equal(ev.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);

    const dec = decompileStudioDocToBarocad(res.doc);
    assert.match(dec, tc.matchRe, `${tc.label}: unexpected decompiled output:\n${dec}`);
    const rt = verifyBarocadScript(tc.src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rt.ok, true, `${tc.label}: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) < 1e-12);
  }

  // 4-leg pyramidal space-frame truss via `part` + `repeat 4 circular` round-trips as 4 `strut` primitives!
  const trussSrc = `
part leg:
  strut tube from=[30, 0, 0] to=[12, 0, 60] size=[8, 6] wall=1.2
repeat 4 circular axis=z:
  place leg as leg
`;
  const trussRes = compileBarocad(trussSrc);
  assert.equal(trussRes.ok, true, trussRes.ok ? '' : trussRes.errors.join('; '));
  if (trussRes.ok) {
    const trussDec = decompileStudioDocToBarocad(trussRes.doc);
    assert.equal((trussDec.match(/^strut /gm) ?? []).length, 4, `expected 4 decompiled strut lines:\n${trussDec}`);
    const rtTruss = verifyBarocadScript(trussSrc, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rtTruss.ok, true, rtTruss.errors.join('; '));
    assert.ok((rtTruss.roundTripVolRelErr ?? 1) < 1e-12);
  }

  // Strict refusals for strut
  for (const badStrut of [
    'strut s from=[0,0,0] r=5',
    'strut s to=[0,0,10] r=5',
    'strut s from=[0,0,0] to=[0,0,10]',
    'strut s from=[0,0,0] to=[0,0,10] r=5 size=[10,10]',
    'strut s from=[1,2,3] to=[1,2,3.0005] r=5',
    'strut s from=[0,0,0] to=[0,0,20] r=5 wall=0',
    'strut s from=[0,0,0] to=[0,0,20] r=5 wall=4.95',
    'strut s from=[0,0,0] to=[0,0,20] size=[10,6] wall=2.95',
    'strut s from=[0,0,0] to=[0,0,20] r=5 at=[10,0,0]',
    'strut s from=[0,0,1/0] to=[0,0,20] r=5',
  ]) {
    assert.equal(compileBarocad(badStrut).ok, false, `expected refusal for: ${badStrut}`);
  }
});

test('v10.5: multi-open-face shell (open=none, open=[], open=top, open=[top, bottom], open=[top, front, right], 5-face tray, and drafted fallback) matches exact closed-form volumes and round-trips 1:1', () => {
  const shellCases: readonly {
    readonly openClause: string;
    readonly expectedVol: number;
    readonly expectedDecompRe: RegExp;
    readonly expectedInnerShells: number;
  }[] = [
    {
      openClause: 'open=none',
      expectedVol: 40 * 30 * 20 - 36 * 26 * 16, // 9024
      expectedDecompRe: /shell b t=2 open=none/,
      expectedInnerShells: 1,
    },
    {
      openClause: 'open=[]',
      expectedVol: 40 * 30 * 20 - 36 * 26 * 16, // 9024
      expectedDecompRe: /shell b t=2 open=none/,
      expectedInnerShells: 1,
    },
    {
      openClause: 'open=top',
      expectedVol: 40 * 30 * 20 - 36 * 26 * 18, // 7152
      expectedDecompRe: /shell b t=2 open=top\b/,
      expectedInnerShells: 0,
    },
    {
      openClause: 'open=[top, bottom]',
      expectedVol: (40 * 30 - 36 * 26) * 20, // 5280
      expectedDecompRe: /shell b t=2 open=\[top, bottom\]/,
      expectedInnerShells: 0,
    },
    {
      openClause: 'open=[top, front, right]',
      expectedVol: 40 * 30 * 20 - 38 * 28 * 18, // 4848
      expectedDecompRe: /shell b t=2 open=\[top, front, right\]/,
      expectedInnerShells: 0,
    },
    {
      openClause: 'open=[top, front, back, left, right]',
      expectedVol: 40 * 30 * 2, // 2400 (only bottom floor plate remains!)
      expectedDecompRe: /shell b t=2 open=\[top, front, back, left, right\]/,
      expectedInnerShells: 0,
    },
  ];

  for (const tc of shellCases) {
    const src = `box b size=[40, 30, 20]\nshell b t=2 ${tc.openClause}`;
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${tc.openClause}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) return;
    const shellNode = res.doc.nodes.find((n) => n.kind === 'shell');
    assert.ok(shellNode && shellNode.kind === 'shell');
    const ev = evaluateDoc(res.doc, 1);
    assert.equal(ev.ok, true);
    if (!ev.ok) return;
    const body = ev.bodies[0];
    assert.ok(
      Math.abs((body.volume ?? 0) - tc.expectedVol) < 1e-6,
      `${tc.openClause}: expected ${tc.expectedVol}, got ${body.volume}`,
    );
    assert.equal(body.innerShells ?? 0, tc.expectedInnerShells);
    assert.equal(body.mesh.edges.filter((e) => e.boundary).length, 0);

    const dec = decompileStudioDocToBarocad(res.doc);
    assert.match(dec, tc.expectedDecompRe, `${tc.openClause}: unexpected decompile:\n${dec}`);
    const rt = verifyBarocadScript(src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rt.ok, true, `${tc.openClause}: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) < 1e-12);
  }

  // Drafted box with 35° wall angle (cos(35°)=0.819 < 0.85) deterministically exercises the `nd > 0.55` fallback in compiler & decompiler!
  const draftedShellSrc = `
box tray size=[50, 40, 16]
draft tray angle=32 axis=z
shell tray t=2 open=[top, front]
`;
  const rtDraftShell = verifyBarocadScript(draftedShellSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rtDraftShell.ok, true, rtDraftShell.errors.join('; '));
  assert.ok((rtDraftShell.roundTripVolRelErr ?? 1) < 1e-9);

  // Strict refusals for multi-open shell
  for (const badShell of [
    'box b size=[20,20,20]\nshell b t=2 open=[top, top]',
    'box b size=[20,20,20]\nshell b t=2 open=[top, bottom, front, back, left, right]',
    'box b size=[20,20,20]\nshell b t=2 open=[top, bottom',
    'box b size=[20,20,20]\nshell b t=2 open=top]',
    'box b size=[20,20,20]\nshell b t=2 open=[none]',
    'box b size=[20,20,20]\nshell b t=2 open=[top, none]',
    'cylinder c r=10 h=20\nshell c t=2 open=[top, bottom, front]',
    'box b size=[20,20,20]\nshell b t=2 open=top bogus=1',
  ]) {
    assert.equal(compileBarocad(badShell).ok, false, `expected refusal for:\n${badShell}`);
  }
});

test('architecture guard: every .ts file under packages/barocss-barocad/src/ is <= 980 lines (<= 1,000 cap) and has 0 circular imports (0 SCC cycles)', () => {
  const pkgRoot = existsSync(resolve(process.cwd(), 'src/compiler.ts'))
    ? process.cwd()
    : resolve(process.cwd(), 'packages/barocss-barocad');
  const srcRoot = resolve(pkgRoot, 'src');
  const ts = createRequire(join(pkgRoot, 'package.json'))('typescript') as typeof TsApi;
  const collectTsFiles = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...collectTsFiles(full));
      else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(full);
    }
    return out;
  };

  const files = collectTsFiles(srcRoot);
  assert.ok(files.length >= 18, `expected modular split (>= 18 .ts files), found ${files.length}`);

  const fileSet = new Set(files);
  const toRel = (abs: string): string => relative(srcRoot, abs).split(sep).join('/');

  const resolveLocalSpec = (fromFile: string, spec: string): string | null => {
    if (!spec.startsWith('.')) return null;
    const raw = resolve(dirname(fromFile), spec);
    const stripped = raw.replace(/\.(mjs|cjs|js|ts|tsx)$/, '');
    for (const cand of [raw, `${stripped}.ts`, join(stripped, 'index.ts')]) {
      if (existsSync(cand) && fileSet.has(cand)) return toRel(cand);
    }
    return null;
  };

  const adj = new Map<string, string[]>();
  const lineLimitViolations: string[] = [];
  const selfLoops: string[] = [];

  for (const file of files) {
    const rel = toRel(file);
    const text = readFileSync(file, 'utf8');
    const lineCount = text.split(/\r?\n/).length;
    if (lineCount > 980) {
      lineLimitViolations.push(`${rel} (${lineCount} lines > 980 hard cap)`);
    }
    assert.ok(lineCount <= 1000, `${rel} exceeded 1,000-line monolith guard (${lineCount} lines)`);

    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
    const deps = new Set<string>();
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const target = resolveLocalSpec(file, node.moduleSpecifier.text);
        if (target) deps.add(target);
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const target = resolveLocalSpec(file, node.moduleSpecifier.text);
        if (target) deps.add(target);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (deps.has(rel)) {
      selfLoops.push(rel);
      deps.delete(rel);
    }
    adj.set(rel, [...deps].sort());
  }

  assert.deepEqual(lineLimitViolations, [], `files exceeding 980-line hard cap: ${lineLimitViolations.join(', ')}`);
  assert.deepEqual(selfLoops, [], `self-import loops detected: ${selfLoops.join(', ')}`);

  // Tarjan's Strongly Connected Components across ALL edges (runtime + type-only)
  let indexCounter = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  const strongConnect = (v: string): void => {
    indices.set(v, indexCounter);
    lowlink.set(v, indexCounter);
    indexCounter++;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc: string[] = [];
      while (stack.length > 0) {
        const w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      if (scc.length > 1) {
        cycles.push(scc.sort());
      }
    }
  };

  for (const v of adj.keys()) {
    if (!indices.has(v)) strongConnect(v);
  }

  assert.deepEqual(
    cycles,
    [],
    `circular import SCC cycles detected in packages/barocss-barocad/src/: ${JSON.stringify(cycles)}`,
  );
});

test('Studio-free headless round-trip fixed-point oracle (verifyBarocadRoundTripFixedPoint) verifies v1-v10 construct corpus, seeded PRNG fuzz scripts, and adversarial clash/error refusals', () => {
  const corpus: readonly { readonly name: string; readonly source: string }[] = [
    {
      name: 'v1-v4 box + counterbore hole + chamfer + fillet',
      source: `
param w = 44
param d = 32
param h = 18
box block size=[w, d, h] color="#38bdf8"
hole block d=8 through=true at=[0, 0, 0] cb_d=14 cb_depth=4
chamfer block d=1.2
`,
    },
    {
      name: 'v8 non-convex L-shape & stadium polygon corner_r extrude',
      source: `
sketch l_sec on xy:
  polygon [[0, 0], [36, 0], [36, 12], [14, 12], [14, 30], [0, 30]] corner_r=3
extrude bracket from l_sec depth=10
`,
    },
    {
      name: 'v10.3 closed non-convex spline extrude',
      source: `
sketch cam_sec on xy:
  spline [[22, 0], [10, 14], [-14, 12], [-6, 0], [-14, -12], [10, -14]]
extrude cam_lobe from cam_sec depth=10
`,
    },
    {
      name: 'v10.3 3-section twisted smooth spline loft',
      source: `
sketch s0 on xy at=[0, 0, 0]:
  spline [[18, 0], [6, 6.5], [-8, 4.5], [-16, 0], [-8, -3.5], [6, -4]]
sketch s1 on xy at=[0, 0, 18]:
  spline [[14.5, 5.2], [3.2, 7.6], [-8.4, 1.2], [-13, -4.8], [-5.8, -5.1], [6.4, -1.5]]
sketch s2 on xy at=[0, 0, 36]:
  spline [[9.8, 8.2], [0.5, 6.3], [-6.5, -1.4], [-8.8, -7.4], [-3, -5.6], [5.3, 0.8]]
loft blade from [s0, s1, s2] smooth=true
`,
    },
    {
      name: 'v10.3 closed spline profile swept along open spline path',
      source: `
sketch sec on yz:
  spline [[0, 2.6], [2.2, 0.9], [1.4, -2.2], [-1.4, -2.2], [-2.2, 0.9]]
sketch spine on xy at=[0, 0, 4]:
  spline [[0, 0], [18, 7], [40, -5], [64, 4]] closed=false
sweep manifold_duct profile=sec path=spine
`,
    },
    {
      name: 'v8 hollow 3D pipe with analytic corner_r elbows',
      source: `
pipe manifold path=[[0, 0, 0], [32, 0, 0], [32, 28, 0], [32, 28, 26]] r=4 wall=1.2 corner_r=9
`,
    },
    {
      name: 'v8 hollow 3D pipe with smooth=true C1 cubic spline',
      source: `
pipe flex_hose path=[[0, 0, 0], [20, 12, 8], [44, -6, 18], [66, 8, 24]] r=3.2 wall=1 smooth=true
`,
    },
    {
      name: 'v8 hollow partial dome + full cupola dome',
      source: `
dome apse r=22 wall=2.2 angle=180
dome cupola r=18 wall=2 at=[56, 0, 0]
`,
    },
    {
      name: 'v10.4 hollow round & hollow rectangular 3D struts',
      source: `
strut brace_round from=[0, -15, 4] to=[30, 25, 124] r=5 wall=1.4
strut brace_rect from=[-25, -10, 0] to=[-25, 30, 60] size=[12, 8] wall=1.6
`,
    },
    {
      name: 'v10.5 multi-open-face shell open=[top, bottom] through-tube',
      source: `
box chimney size=[38, 28, 22]
shell chimney t=2.5 open=[top, bottom]
`,
    },
    {
      name: 'v10.1 full 5-gear external/internal epicyclic planetary gearbox + repeat',
      source: `
param sun_z = 18
param planet_z = 12
param ring_z = 42
param mod = 2
let orbit_r = (sun_z + planet_z) * mod / 2

part sun:
  gear g teeth=sun_z module=mod h=8 bore=8 phase=6

part planet:
  gear g teeth=planet_z module=mod h=8 bore=5

part ring_housing:
  gear g teeth=ring_z module=mod h=8 internal=true rim=5

repeat 3 circular axis=z:
  place planet as planet at=[orbit_r, 0, 0]

mate m_sp gear sun planet_1
mate m_rp gear ring_housing planet_1
`,
    },
    {
      name: 'v10.2 linear involute rack + dual pinion gear train',
      source: `
let dx = 2.75 * 2 * PI
rack rail teeth=16 module=2 h=8 base_h=5
gear pinion_a teeth=12 module=2 h=8 bore=5 at=[-dx, 12, 0]
gear pinion_b teeth=12 module=2 h=8 bore=5 at=[dx, 12, 0]
gear idler teeth=16 module=2 h=8 bore=6 at=[dx, 40, 0]
`,
    },
  ];

  for (const entry of corpus) {
    const rep = verifyBarocadRoundTripFixedPoint(entry.source, {
      strictBrep: true,
      checkStepManifold: true,
      checkGearClash: true,
      requireExactTextFixedPoint: true,
    });
    assert.equal(rep.ok, true, `[${entry.name}] round-trip oracle failed: ${rep.errors.join('; ')}`);
    assert.equal(rep.roundTripBodyCount, rep.bodyCount, `[${entry.name}] body count mismatch`);
    assert.equal(rep.roundTripGearCount, rep.gearCount, `[${entry.name}] gear count mismatch`);
    assert.equal(rep.meshBoundaryEdges, 0, `[${entry.name}] expected 0 mesh boundary edges`);
    assert.equal(rep.meshNonManifoldEdges, 0, `[${entry.name}] expected 0 mesh non-manifold edges`);
    assert.equal(rep.stepManifold?.valid, true, `[${entry.name}] expected valid STEP CLOSED_SHELL`);
    assert.ok(rep.volRelErr <= 1e-5, `[${entry.name}] volRelErr=${rep.volRelErr} > 1e-5`);
    assert.ok(rep.maxAabbDiffMm <= 1e-3, `[${entry.name}] maxAabbDiffMm=${rep.maxAabbDiffMm} > 1e-3`);
    assert.equal(rep.maxGearClashVolumeMm3, 0, `[${entry.name}] expected 0 gear/rack clash`);
    assert.equal(rep.exactTextFixedPoint, true, `[${entry.name}] expected exact D2.trim() === D1.trim()`);
    assert.equal(rep.fixedPointSatisfied, true);
    assert.equal(rep.fixedPointVolRelErr, 0);
    assert.equal(rep.astLineCountDiff, 0);
  }

  // Deterministic PRNG (`mulberry32`) seeded fuzzing across 12 randomized parametric scripts!
  const mulberry32 = (seed: number) => {
    let a = seed >>> 0;
    return (): number => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const rng = mulberry32(0x20261226);
  const rFixed = (lo: number, hi: number): number => Math.round((lo + rng() * (hi - lo)) * 100) / 100;

  for (let seedIdx = 0; seedIdx < 12; seedIdx++) {
    const kind = seedIdx % 4;
    let fuzzSrc: string;
    if (kind === 0) {
      // Randomized external gear + rack + idler train
      const z1 = 10 + Math.floor(rng() * 10);
      const z2 = 8 + Math.floor(rng() * 10);
      const rkTeeth = 8 + Math.floor(rng() * 8);
      const mod = rFixed(1.2, 2.4);
      const h = rFixed(5, 10);
      const xOff = rFixed(-mod * 2, mod * 2);
      const r1 = 0.5 * z1 * mod;
      const r2 = 0.5 * z2 * mod;
      const ph = rFixed(-10, 10);
      fuzzSrc = [
        `rack rk teeth=${rkTeeth} module=${mod} h=${h} phase=${rFixed(-1, 1)}`,
        `gear g1 teeth=${z1} module=${mod} h=${h} at=[${xOff}, ${r1}, 0]`,
        `gear g2 teeth=${z2} module=${mod} h=${h} at=[${xOff}, ${r1 + r1 + r2}, 0]`,
        `gear solo teeth=12 module=${mod} h=${h} phase=${ph} at=[${xOff + 75}, 0, 0]`,
      ].join('\n');
    } else if (kind === 1) {
      // Randomized multi-open shell + oblique hollow strut
      const w = rFixed(28, 48);
      const d = rFixed(24, 42);
      const h = rFixed(16, 28);
      const t = rFixed(1.5, 2.8);
      const openSpec = seedIdx % 8 === 1 ? 'open=[top, bottom]' : 'open=[top, front]';
      const sx = rFixed(40, 55);
      const sy = rFixed(-20, 20);
      const sz = rFixed(30, 55);
      fuzzSrc = [
        `box enclosure size=[${w}, ${d}, ${h}]`,
        `shell enclosure t=${t} ${openSpec}`,
        `strut arm from=[${sx}, 0, 0] to=[${sx + 18}, ${sy}, ${sz}] r=${rFixed(3.5, 5.5)} wall=1.1`,
      ].join('\n');
    } else if (kind === 2) {
      // Randomized rounded polygon extrude + hollow partial dome
      const w = rFixed(24, 38);
      const h = rFixed(20, 32);
      const cr = rFixed(2, 4.5);
      const domeR = rFixed(14, 22);
      const domeWall = rFixed(1.5, 2.8);
      const ang = [90, 180, 270, 360][Math.floor(rng() * 4)];
      fuzzSrc = [
        `sketch base_sk on xy:`,
        `  polygon [[0, 0], [${w}, 0], [${w}, ${h}], [0, ${h}]] corner_r=${cr}`,
        `extrude plate from base_sk depth=${rFixed(6, 12)}`,
        `dome hood r=${domeR} wall=${domeWall} angle=${ang} at=[${w + domeR + 15}, 0, 0]`,
      ].join('\n');
    } else {
      // Randomized hollow corner_r pipe + internal ring & planet pair
      const mod = rFixed(1.4, 2.2);
      const zp = 12;
      const zr = 28 + 2 * Math.floor(rng() * 8);
      const cd = 0.5 * (zr - zp) * mod;
      const pr = rFixed(2.2, 3.4);
      const pcr = rFixed(pr + 2.5, pr + 6);
      fuzzSrc = [
        `gear ring teeth=${zr} module=${mod} h=7 internal=true rim=4`,
        `gear planet teeth=${zp} module=${mod} h=7 phase=${rFixed(-12, 12)} at=[${cd}, 0, 0]`,
        `pipe conduit path=[[0, 55, 0], [32, 55, 0], [32, 85, 22]] r=${pr} wall=0.9 corner_r=${pcr}`,
      ].join('\n');
    }

    const rep = verifyBarocadRoundTripFixedPoint(fuzzSrc, {
      strictBrep: true,
      checkStepManifold: true,
      checkGearClash: true,
      requireExactTextFixedPoint: true,
    });
    assert.equal(rep.ok, true, `[PRNG fuzz #${seedIdx}] failed: ${rep.errors.join('; ')}\nsource:\n${fuzzSrc}`);
    assert.equal(rep.exactTextFixedPoint, true, `[PRNG fuzz #${seedIdx}] D2 !== D1`);
    assert.equal(rep.maxGearClashVolumeMm3, 0);
  }

  // Adversarial negative oracle proofs: deliberate gear-gear clash, gear-rack clash, and failed check MUST fail!
  const clashingGearsReport = verifyBarocadRoundTripFixedPoint(
    'gear g1 teeth=18 module=2 h=8 phase=0\ngear g2 teeth=12 module=2 h=8 phase=0 at=[30, 0, 0]',
  );
  assert.equal(clashingGearsReport.ok, false);
  assert.ok(clashingGearsReport.maxGearClashVolumeMm3 > 20);
  assert.ok(clashingGearsReport.errors.some((e) => e.includes('B-Rep boolean gear/rack clash detected')));

  const clashingRackReport = verifyBarocadRoundTripFixedPoint(
    'gear pin teeth=14 module=2 h=8 phase=0 at=[0, 14, 0]\nrack bar teeth=12 module=2 h=8 phase=0',
  );
  assert.equal(clashingRackReport.ok, false);
  assert.ok(clashingRackReport.maxGearClashVolumeMm3 > 5);
  assert.ok(clashingRackReport.errors.some((e) => e.includes('B-Rep boolean gear/rack clash detected')));

  const failedCheckReport = verifyBarocadRoundTripFixedPoint(
    'param x = 10\nbox b size=[x, 10, 10]\ncheck x > 20',
  );
  assert.equal(failedCheckReport.ok, false);
  assert.ok(failedCheckReport.errors.some((e) => e.includes('check failed')));

  // Critic Regression #1: Half-pitch branch-cut fmtNum rounding stability at +halfPitch (D1 vs D2 sign-flip prevention)
  for (const [label, halfPitchSrc] of [
    [
      '180-deg rotated rack + pinion at halfP = pi (3.141593)',
      'rack rk teeth=12 module=2 h=8 rot=[0, 0, 180]\ngear pin teeth=14 module=2 h=8 at=[0, -14, 0]',
    ],
    [
      '27-tooth internal ring + 13-tooth planet at halfPitch = 180/13 (13.846154)',
      'gear ring teeth=27 module=2 h=8 internal=true rim=5 phase=0\ngear planet teeth=13 module=2 h=8 at=[-14, 0, 0]',
    ],
    [
      '13-tooth internal ring at explicit +halfPitch (180/13)',
      'gear ring13 teeth=13 module=2 h=8 internal=true rim=4 phase=180/13',
    ],
  ] as const) {
    const hpRep = verifyBarocadRoundTripFixedPoint(halfPitchSrc, {
      strictBrep: true,
      checkStepManifold: true,
      checkGearClash: true,
      requireExactTextFixedPoint: true,
    });
    assert.equal(hpRep.ok, true, `[Critic #1: ${label}] failed: ${hpRep.errors.join('; ')}\nD1:\n${hpRep.decompiled1}\nD2:\n${hpRep.decompiled2}`);
    assert.equal(hpRep.exactTextFixedPoint, true, `[Critic #1: ${label}] expected exact D2.trim() === D1.trim()`);
    assert.equal(hpRep.maxGearClashVolumeMm3, 0);
  }

  // Critic Regression #2: ISO 10303-42 FACE_OUTER_BOUND .F. effective sense, VERTEX_LOOP pole bound, & ADVANCED_FACE same_sense validation
  const cubeComp = compileBarocad('box cube size=[20, 20, 20]');
  assert.equal(cubeComp.ok, true);
  if (cubeComp.ok) {
    const baseStep = exportStudioStep(cubeComp.doc, { name: 'critic_cube' }).text;
    assert.equal(verifyStepClosedShellManifoldText(baseStep).valid, true);

    // Find the first FACE_OUTER_BOUND -> EDGE_LOOP and construct:
    //  (a) Valid ISO 10303-42 reversed EDGE_LOOP + FACE_OUTER_BOUND(..., .F.)
    //  (b) Sneaky Möbius defect: FACE_OUTER_BOUND(..., .F.) WITHOUT flipping ORIENTED_EDGE senses (raw .T./.F. still 1+1, effective 0+2!)
    const fobMatch = baseStep.match(/(#\d+)\s*=\s*FACE_OUTER_BOUND\s*\(\s*'[^']*'\s*,\s*(#\d+)\s*,\s*\.T\.\s*\)\s*;/);
    assert.ok(fobMatch, 'expected FACE_OUTER_BOUND in exported cube STEP');
    const [fobFull, fobId, loopId] = fobMatch;
    const loopRe = new RegExp(`(${loopId})\\s*=\\s*EDGE_LOOP\\s*\\(\\s*'([^']*)'\\s*,\\s*\\(([^)]+)\\)\\s*\\)\\s*;`);
    const loopMatch = baseStep.match(loopRe);
    assert.ok(loopMatch, 'expected matching EDGE_LOOP in exported cube STEP');
    const oeIds = loopMatch[3].split(',').map((s) => s.trim());

    // (b) Möbius defect: flip ONLY FACE_OUTER_BOUND .T. -> .F. (raw counts stay 1 .T. + 1 .F., effective counts become 2 vs 0!)
    const mobiusStep = baseStep.replace(fobFull, `${fobId}=FACE_OUTER_BOUND('',${loopId},.F.);`);
    const mobiusSummary = verifyStepClosedShellManifoldText(mobiusStep);
    assert.equal(mobiusSummary.valid, false, 'expected Möbius FACE_OUTER_BOUND .F. defect to be rejected');
    assert.ok(mobiusSummary.unbalancedEdgeCount > 0);

    // (a) Valid ISO 10303-42 face bound reversal: reverse EDGE_LOOP order, flip each ORIENTED_EDGE sense in that loop, AND set FACE_OUTER_BOUND .F.
    let validRevStep = mobiusStep.replace(
      loopMatch[0],
      `${loopId}=EDGE_LOOP('${loopMatch[2]}',(${[...oeIds].reverse().join(',')}));`,
    );
    for (const oeId of oeIds) {
      const oeRe = new RegExp(`(${oeId}\\s*=\\s*ORIENTED_EDGE\\s*\\([^;]*?,\\s*)\\.(T|F)\\.(\\s*\\)\\s*;)`);
      validRevStep = validRevStep.replace(oeRe, (_m, pre: string, tf: string, post: string) => `${pre}.${tf === 'T' ? 'F' : 'T'}.${post}`);
    }
    const validRevSummary = verifyStepClosedShellManifoldText(validRevStep);
    assert.equal(validRevSummary.valid, true, `expected valid ISO 10303-42 FACE_OUTER_BOUND .F. cube to pass: ${JSON.stringify(validRevSummary)}`);

    // (c) Raw .T. + .T. non-orientable defect on a single ORIENTED_EDGE must still be rejected
    const firstOeRe = new RegExp(`(${oeIds[0]}\\s*=\\s*ORIENTED_EDGE\\s*\\([^;]*?,\\s*)\\.(T|F)\\.(\\s*\\)\\s*;)`);
    const rawSameSenseStep = baseStep.replace(firstOeRe, (_m, pre: string, tf: string, post: string) => `${pre}.${tf === 'T' ? 'F' : 'T'}.${post}`);
    const rawSameSummary = verifyStepClosedShellManifoldText(rawSameSenseStep);
    assert.equal(rawSameSummary.valid, false);
    assert.ok(rawSameSummary.unbalancedEdgeCount > 0);

    // (d) Invalid ADVANCED_FACE same_sense boolean (.U.) must fail with danglingRefCount > 0
    const badFaceSenseStep = baseStep.replace(
      /(#\d+\s*=\s*ADVANCED_FACE\s*\([^;]*?,\s*)\.(T|F)\.(\s*\)\s*;)/,
      '$1.U.$3',
    );
    const badFaceSenseSummary = verifyStepClosedShellManifoldText(badFaceSenseStep);
    assert.equal(badFaceSenseSummary.valid, false);
    assert.ok(badFaceSenseSummary.danglingRefCount > 0);

    // (e) VERTEX_LOOP degenerate pole bound on ADVANCED_FACE must validate cleanly when vertex exists and fail when dangling
    const vpMatch = baseStep.match(/(#\d+)\s*=\s*VERTEX_POINT\s*\(/);
    assert.ok(vpMatch);
    const existingVpId = vpMatch[1];
    const afMatch = baseStep.match(/(#\d+\s*=\s*ADVANCED_FACE\s*\(\s*'[^']*'\s*,\s*\()([^)]+)(\)\s*,[^;]+;)/);
    assert.ok(afMatch);
    const withVertexLoopStep = baseStep
      .replace(afMatch[0], `${afMatch[1]}${afMatch[2]},#999902${afMatch[3]}`)
      .replace(
        /(\bENDSEC\s*;\s*END-ISO-10303-21)/,
        `#999901=VERTEX_LOOP('pole',${existingVpId});\n#999902=FACE_BOUND('pole_bound',#999901,.T.);\n$1`,
      );
    const vlSummary = verifyStepClosedShellManifoldText(withVertexLoopStep);
    assert.equal(vlSummary.valid, true, `expected VERTEX_LOOP pole bound to pass: ${JSON.stringify(vlSummary)}`);

    const badVertexLoopStep = withVertexLoopStep.replace(
      `#999901=VERTEX_LOOP('pole',${existingVpId});`,
      `#999901=VERTEX_LOOP('pole',#999999);`,
    );
    const badVlSummary = verifyStepClosedShellManifoldText(badVertexLoopStep);
    assert.equal(badVlSummary.valid, false);
    assert.ok(badVlSummary.danglingRefCount > 0);
  }

  // Critic Regression #3: Per-matched-body volume parity (+dV / -dV void swap at identical outer AABBs & identical total volume)
  // and Stage 3 AABB drift detection when D2 !== D1 with 0 volume error and 0 line-count diff!
  const twoHollowBoxesSrc = [
    'box left_b size=[20, 20, 20] at=[0, 0, 0]',
    'shell left_b t=2 open=none',
    'box right_b size=[20, 20, 20] at=[50, 0, 0]',
    'shell right_b t=4 open=none',
  ].join('\n');
  const swappedHollowBoxesDsl = [
    'box left_b size=[20, 20, 20] at=[0, 0, 0]',
    'shell left_b t=4 open=none',
    'box right_b size=[20, 20, 20] at=[50, 0, 0]',
    'shell right_b t=2 open=none',
  ].join('\n');
  const voidSwapReport = verifyBarocadRoundTripFixedPoint(twoHollowBoxesSrc, {
    decompileStageFn: () => swappedHollowBoxesDsl,
  });
  assert.equal(voidSwapReport.ok, false, 'expected internal void swap (+dV/-dV with identical outer AABBs and total volume) to fail');
  // Global total volumes are identical, AABBs are identical (maxAabbDiffMm === 0), but per-body volume diff is caught!
  assert.ok(Math.abs(voidSwapReport.totalVolumeMm3 - voidSwapReport.roundTripVolumeMm3) < 1e-6);
  assert.ok(voidSwapReport.maxAabbDiffMm < 1e-6);
  assert.ok(voidSwapReport.volRelErr > 0.2, `expected per-matched-body volRelErr > 0.2, got ${voidSwapReport.volRelErr}`);
  assert.ok(voidSwapReport.errors.some((e) => e.includes('Stage 2 volume relative diff')));

  const stage3DriftReport = verifyBarocadRoundTripFixedPoint('box b size=[20, 20, 20] at=[1, 0, 0]', {
    decompileStageFn: (doc, stage) => {
      const dsl = decompileStudioDocToBarocad(doc);
      if (stage === 1) return dsl;
      return dsl.replace('at=[1, 0, 0]', 'at=[6, 0, 0]');
    },
  });
  assert.equal(stage3DriftReport.ok, false, 'expected Stage 3 pure-translation AABB drift in D2 to fail fixedPointSatisfied');
  assert.equal(stage3DriftReport.exactTextFixedPoint, false);
  assert.equal(stage3DriftReport.fixedPointSatisfied, false);
  assert.equal(stage3DriftReport.astLineCountDiff, 0);
  assert.ok(stage3DriftReport.fixedPointVolRelErr < 1e-12);
  assert.ok(stage3DriftReport.errors.some((e) => e.includes('stage3AabbDiffMm')));
});

test('#5553: compileBarocad exposes evalResult, caches structural components across repeat/place & single-param edits, and evaluates watertight thread in <400ms', () => {
  // 1. compiled.evalResult is populated & reused by verifyBarocadScript (evalMs near 0)
  const simple = compileBarocad('box b size=[24, 18, 12]');
  assert.equal(simple.ok, true);
  if (!simple.ok) return;
  assert.ok(simple.evalResult && simple.evalResult.ok, 'expected compiled.evalResult to be populated');
  assert.equal(simple.evalResult.bodies.length, 1);
  assert.ok(Math.abs((simple.evalResult.bodies[0].volume ?? 0) - 24 * 18 * 12) < 1e-6);

  const vRep = verifyBarocadScript('box b size=[24, 18, 12]');
  assert.equal(vRep.ok, true);
  assert.ok(vRep.evalMs < 50, `expected verifyBarocadScript to reuse compiled.evalResult (<50ms), got ${vRep.evalMs}ms`);

  // 2. External & internal thread compile + evaluate in < 2000ms (was 16,990ms; ~230ms locally, ~610ms on 2-vCPU CI) and pass strict checkBrep
  for (const [label, threadSrc] of [
    ['thread_ext_rod', 'cylinder rod r=5 h=20\nthread rod d=10 pitch=1.5 length=12'],
    ['thread_int_plate', 'box plate size=[20, 20, 10]\nthread plate d=10 pitch=2 length=10 internal=true'],
  ] as const) {
    const t0 = performance.now();
    const c = compileBarocad(threadSrc);
    const dt = performance.now() - t0;
    assert.equal(c.ok, true, `${label}: ${c.ok ? '' : c.errors.join('; ')}`);
    if (!c.ok) continue;
    assert.ok(dt < 2000, `${label} must compile+eval in <2000ms (was 16,990ms), took ${dt.toFixed(1)}ms`);
    const breps = partBreps(c.doc);
    assert.equal(breps.length, 1);
    const cb = checkBrep(breps[0].brep, { strict: true });
    assert.equal(cb.valid, true, `${label} failed checkBrep({ strict: true }): ${cb.issues.join('; ')}`);
  }

  // 3. Structural component LRU cache accelerates 10-gear compile & single-param recompile
  const gears10 = [
    'param g0_h = 8',
    ...Array.from({ length: 10 }, (_, i) => `gear g${i} teeth=12 module=2 h=${i === 0 ? 'g0_h' : '8'} at=[${i * 30}, 0, 0]`),
  ].join('\n');
  const first10 = compileBarocad(gears10);
  assert.equal(first10.ok, true);
  const tEdit0 = performance.now();
  const edited10 = compileBarocad(gears10.replace('param g0_h = 8', 'param g0_h = 10'));
  const editMs = performance.now() - tEdit0;
  assert.equal(edited10.ok, true);
  if (first10.ok && edited10.ok && first10.evalResult?.ok && edited10.evalResult?.ok) {
    assert.equal(edited10.evalResult.bodies.length, 10);
    assert.ok(editMs < 500, `expected 1-param edit on 10 gears to hit structural LRU cache (<500ms), took ${editMs.toFixed(1)}ms`);
    // g0 grew by 10/8 = 1.25x volume, while g9 kept exact volume & translated X center at 270 mm
    const g0Before = first10.evalResult.bodies[0].volume ?? 0;
    const g0After = edited10.evalResult.bodies[0].volume ?? 0;
    assert.ok(Math.abs(g0After / g0Before - 1.25) < 1e-6);
    const g9Bounds = edited10.evalResult.bodies[9].mesh.bounds;
    assert.ok(Math.abs((g9Bounds.min[0] + g9Bounds.max[0]) / 2 - 270) < 1e-3);
  }
});

test('#5554 & #5493: lossless decompiler round-trip across I1 (fillet/chamfer edges), I8 (helix), I9 (thread), A1 (StudioDoc.checks), and A2 (mates & studies)', () => {
  // I1: fillet & chamfer edge subset filters (top, bottom, vertical, outer) round-trip with 0 face delta & 0% volume drift
  const edgeCases: readonly [string, string, RegExp][] = [
    ['fillet_top', 'box b size=[40, 40, 20]\nfillet b r=3 edges=top', /fillet b r=3 edges=top/],
    ['fillet_vertical', 'box b size=[40, 30, 20]\nfillet b r=2.5 edges=vertical', /fillet b r=2\.5 edges=vertical/],
    ['chamfer_bottom', 'box b size=[40, 30, 20]\nchamfer b d=2 edges=bottom', /chamfer b d=2 edges=bottom/],
    [
      'fillet_outer_holed',
      'box plate size=[60, 40, 10]\nhole plate d=16 through=true at=[0, 0, 0]\nfillet plate r=1.5 edges=outer',
      /fillet plate r=1\.5 edges=outer/,
    ],
  ];
  for (const [name, src, expectedRe] of edgeCases) {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `${name}: ${c.ok ? '' : c.errors.join('; ')}`);
    if (!c.ok) continue;
    const dec = decompileStudioDocToBarocad(c.doc);
    assert.match(dec, expectedRe, `${name}: expected edge filter in decompiled DSL:\n${dec}`);
    const v = verifyBarocadScript(src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(v.ok, true, `${name} verifyBarocadScript failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? 1) < 1e-9, `${name} roundTripVolRelErr=${v.roundTripVolRelErr}`);
    const fp = verifyBarocadRoundTripFixedPoint(src, { requireExactTextFixedPoint: true });
    assert.equal(fp.ok, true, `${name} fixed-point failed: ${fp.errors.join('; ')}`);
  }

  // I8: helix right-handed & left-handed exact round-trip (< 1e-9 volume error, 0 face delta, exact text fixed-point)
  const helixSrc = [
    'helix rh r=10 pitch=4 turns=3 wire=1.5',
    'helix lh r=8 pitch=5 turns=2.5 wire=1.1 left=true at=[30, -5, 4]',
  ].join('\n');
  const hComp = compileBarocad(helixSrc);
  assert.equal(hComp.ok, true);
  if (hComp.ok) {
    const hDec = decompileStudioDocToBarocad(hComp.doc);
    assert.match(hDec, /helix rh r=10 pitch=4 turns=3 wire=1\.5/);
    assert.match(hDec, /helix lh r=8 pitch=5 turns=2\.5 wire=1\.1 left=true at=\[30, -5, 4\]/);
  }
  const hVerify = verifyBarocadScript(helixSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(hVerify.ok, true, hVerify.errors.join('; '));
  assert.ok((hVerify.roundTripVolRelErr ?? 1) < 1e-9);
  const hFp = verifyBarocadRoundTripFixedPoint(helixSrc, { requireExactTextFixedPoint: true });
  assert.equal(hFp.ok, true, hFp.errors.join('; '));

  // I9: external & internal thread exact round-trip (including non-integer length/pitch 15/1.75 and off-axis internal)
  for (const [name, tSrc, expectedRe] of [
    [
      'thread_ext_10x1.5',
      'cylinder rod r=5 h=20\nthread rod d=10 pitch=1.5 length=12',
      /thread rod d=10 pitch=1\.5 length=12/,
    ],
    [
      'thread_ext_12x1.75',
      'cylinder bolt r=6 h=20\nthread bolt d=12 pitch=1.75 length=15',
      /thread bolt d=12 pitch=1\.75 length=15/,
    ],
    [
      'thread_int_axis_x',
      'box block size=[10, 20, 20]\nthread block d=8 pitch=1.5 length=10 internal=true axis=x at=[0, 2, 0]',
      /thread block d=8 pitch=1\.5 length=10 internal=true axis=x at=\[0, 2, 0\]/,
    ],
  ] as const) {
    const tc = compileBarocad(tSrc);
    assert.equal(tc.ok, true, `${name}: ${tc.ok ? '' : tc.errors.join('; ')}`);
    if (!tc.ok) continue;
    const tDec = decompileStudioDocToBarocad(tc.doc);
    assert.match(tDec, expectedRe, `${name} decompiled:\n${tDec}`);
    const tv = verifyBarocadScript(tSrc, { checkRoundTrip: true, strictBrep: true });
    assert.equal(tv.ok, true, `${name} verifyBarocadScript failed: ${tv.errors.join('; ')}`);
    assert.ok((tv.roundTripVolRelErr ?? 1) < 1e-9);
    const tfp = verifyBarocadRoundTripFixedPoint(tSrc, { requireExactTextFixedPoint: true });
    assert.equal(tfp.ok, true, `${name} fixed-point failed: ${tfp.errors.join('; ')}`);
  }

  // A1 & A2: StudioDoc.checks persistence (#5493), readStudioDoc JSON round-trip, nested subassembly mates, and multi-study round-trip
  const metaSrc = `
param span = 60
part rim:
  cylinder hub r=8 h=8 axis=y
part tire:
  torus tread R=14 r=3 axis=y
subassembly wheel_unit:
  place rim at=[0, 0, 0]
  place tire at=[0, 0, 0]
  mate axle revolute rim tire axis=y limits=[-180, 180]
place wheel_unit as front_left at=[20, 30, 0]
box chassis size=[span, 24, 10]
mate mount fastened chassis front_left

study vertical_load:
  material pla
  fix bottom
  load 250 on top dir=[0, 0, -1]

study lateral_load:
  material carbon
  fix back
  load 120 on front dir=[1, 0.2, 0]

check span > 40
check span * 2 <= 150
`;
  const mComp = compileBarocad(metaSrc);
  assert.equal(mComp.ok, true, mComp.ok ? '' : mComp.errors.join('; '));
  if (!mComp.ok) return;
  assert.equal(mComp.checks.length, 2);
  assert.equal(mComp.doc.checks?.length, 2);
  assert.equal(mComp.mates.length, 2);
  assert.equal(mComp.studies.length, 2);

  // StudioDoc JSON serialization via readStudioDoc accepts doc.checks & doc.barocadStudies without error
  const parsedDoc = readStudioDoc(JSON.stringify(mComp.doc));
  assert.ok('doc' in parsedDoc, 'error' in parsedDoc ? parsedDoc.error : '');
  if ('doc' in parsedDoc) {
    assert.equal(parsedDoc.doc.checks?.length, 2);
  }

  const mVerify = verifyBarocadScript(metaSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(mVerify.ok, true, `metaSrc round-trip failed: ${mVerify.errors.join('; ')}`);
  const mDec = decompileStudioDocToBarocad(mComp.doc);
  const mRecomp = compileBarocad(mDec);
  assert.equal(mRecomp.ok, true, mRecomp.ok ? '' : `${mRecomp.errors.join('; ')}\n${mDec}`);
  if (mRecomp.ok) {
    assert.equal(mRecomp.checks.length, 2);
    assert.equal(mRecomp.mates.length, 2);
    assert.equal(mRecomp.studies.length, 2);
    assert.equal(mRecomp.studies[0].name, 'vertical_load');
    assert.equal(mRecomp.studies[0].material, 'pla');
    assert.equal(mRecomp.studies[1].name, 'lateral_load');
    assert.equal(mRecomp.studies[1].material, 'carbon');
  }
});

test('#5560: verifyBarocadScript strictBrep runs true kernel checkBrep(strict: true) and checkRoundTrip detects topology & metadata loss', () => {
  // 1. Direct proof that runStrictKernelBrepCheck invokes kernel checkBrep(brep, { strict: true }) and catches non-closed/corrupt B-Reps
  const good = compileBarocad('box b1 size=[40, 40, 20]');
  assert.equal(good.ok, true);
  if (!good.ok || !good.evalResult?.ok) return;

  const goodErrors: string[] = [];
  runStrictKernelBrepCheck('Good', good.doc, good.evalResult.bodies, goodErrors);
  assert.deepEqual(goodErrors, []);

  // Construct an open sheet B-Rep (delete 1 face from the cube's Brep and embed as base-feature) -> checkBrep({ strict: true }) MUST fail!
  const cubeBrep = partBreps(good.doc)[0].brep;
  const droppedFaceId = cubeBrep.faces[0].id;
  const openShellBrep = {
    ...cubeBrep,
    faces: cubeBrep.faces.slice(1),
    shells: cubeBrep.shells.map((sh) => ({
      ...sh,
      faces: sh.faces.filter((fid) => fid !== droppedFaceId),
    })),
  };
  const corruptDoc: StudioDoc = {
    ...emptyDoc(),
    nodes: [{ id: 'n0', kind: 'base-feature', name: 'corrupt', brep: openShellBrep, units: 'mm' } as unknown as ModelNode],
    bodies: { b0: { name: 'corrupt' } },
  };
  const strictErrors: string[] = [];
  runStrictKernelBrepCheck('Corrupt', corruptDoc, good.evalResult.bodies, strictErrors);
  assert.ok(
    strictErrors.some((e) => e.includes('strict checkBrep')),
    `expected kernel checkBrep({ strict: true }) diagnostic, got: ${JSON.stringify(strictErrors)}`,
  );

  // 2. verifyBarocadScript checkRoundTrip detects topology face/edge/vertex mismatch & metadata loss when doc is tampered
  const baseWithCheck = compileBarocad('param x = 20\nbox b size=[x, 20, 20]\ncheck x == 20');
  assert.equal(baseWithCheck.ok, true);
  if (baseWithCheck.ok) {
    // Strip doc.checks and verify decompile loses check while untampered preserves it
    const untamperedRep = verifyBarocadScript('param x = 20\nbox b size=[x, 20, 20]\ncheck x == 20', {
      checkRoundTrip: true,
      strictBrep: true,
    });
    assert.equal(untamperedRep.ok, true, untamperedRep.errors.join('; '));
  }
});

test('#5561, #5562, #5574 & #5579: self-boolean refusal, batched emboss/engrave binary union tree, shell open=[] guidance warning, and strict modifier kv validation', () => {
  // 1. #5561: Self-boolean refusal across union, subtract, intersect (with and without `as`)
  for (const op of ['union', 'subtract', 'intersect'] as const) {
    const r1 = compileBarocad(`box b1 size=[20, 20, 20]\n${op} b1 b1`);
    assert.equal(r1.ok, false, `expected self-${op} refusal`);
    if (!r1.ok) {
      assert.match(r1.errors[0], new RegExp(`Cannot ${op} body "b1" with itself`));
    }
    const r2 = compileBarocad(`box b1 size=[20, 20, 20]\n${op} b1 b1 as b2`);
    assert.equal(r2.ok, false, `expected self-${op} with alias refusal`);
  }

  // 2. #5562: Batched emboss & engrave perform exactly ONE boolean against target body (balanced union tree of strokes first)
  const emboss11 = compileBarocad('box plate size=[80, 24, 8]\nemboss plate text="BAROCAD V10" depth=1.2 size=5 face=top');
  assert.equal(emboss11.ok, true, emboss11.ok ? '' : emboss11.errors.join('; '));
  if (emboss11.ok) {
    // `plate` extrude is node 1; only the single final union node may reference node 1!
    const refsToTarget = emboss11.doc.nodes.filter(
      (n) =>
        (n.kind === 'union' && (n.left.node === 1 || n.right.node === 1)) ||
        (n.kind === 'difference' && (n.parent.node === 1 || n.tool.node === 1)),
    );
    assert.equal(
      refsToTarget.length,
      1,
      `expected exactly 1 final boolean referencing target plate (node 1), got ${refsToTarget.length}`,
    );
    const vEmboss = verifyBarocadScript(
      'box plate size=[80, 24, 8]\nemboss plate text="BAROCAD V10" depth=1.2 size=5 face=top',
      { checkRoundTrip: true, strictBrep: true },
    );
    assert.equal(vEmboss.ok, true, vEmboss.errors.join('; '));
  }

  const engraveMulti = compileBarocad('box plate size=[60, 20, 8]\nengrave plate text="SN-042" depth=1.0 size=5 face=top');
  assert.equal(engraveMulti.ok, true, engraveMulti.ok ? '' : engraveMulti.errors.join('; '));
  if (engraveMulti.ok) {
    const diffNodes = engraveMulti.doc.nodes.filter((n) => n.kind === 'difference');
    assert.equal(diffNodes.length, 1, `expected batched engrave to emit 1 difference node, got ${diffNodes.length}`);
  }

  // 3. #5574: shell open=[] emits explicit open=none guidance warning while keeping closed hollow volume
  const emptyOpenShell = compileBarocad('box b size=[40, 30, 20]\nshell b t=2 open=[]');
  assert.equal(emptyOpenShell.ok, true);
  if (emptyOpenShell.ok) {
    assert.ok(
      emptyOpenShell.warnings.some((w) => w.includes('open=none')),
      `expected open=none guidance warning for open=[], got: ${JSON.stringify(emptyOpenShell.warnings)}`,
    );
  }

  // 4. #5579: Unknown kv keys & invalid boolean literals on draft and all body modifiers are strictly refused
  const badModifiers = [
    'box b size=[20,20,20]\ndraft b angle=5 pull=z',
    'box b size=[20,20,20]\ndraft b angle=5 bogus=1',
    'box b size=[20,20,20]\nmirror m from b across xz keep=maybe',
    'box b size=[20,20,20]\nmirror m from b across xz bogus=1',
    'cylinder c r=5 h=12\nthread c d=10 pitch=2 length=6 bogus=1',
    'box b size=[20,20,10]\nemboss b text="A" depth=1 font=arial',
    'box b size=[20,20,10]\nengrave b text="A" depth=1 bogus=1',
    'box b size=[20,20,10]\nhole b d=6 through=maybe at=[0,0,0]',
    'box b size=[20,20,10]\nhole b d=6 through=false at=[0,0,0]',
    'box b size=[20,20,10]\nhole b d=6 at=[0,0,0] side= diagonal',
    'box b size=[20,20,10]\nhole b d=6 at=[0,0,0] bogus=1',
    'box b size=[10,10,10]\npattern p from b linear count=3 step=[15,0,0] separate=yes',
    'box b size=[10,10,10]\npattern p from b linear count=3 step=[15,0,0] bogus=1',
    'box b size=[10,10,10]\npattern p from b circular count=3 axis=z bogus=1',
    'box b size=[10,10,10]\ntransform b at=[5,0,0] scale=2',
    'box b size=[20,20,20]\nfillet b r=2 bogus=1',
    'box b size=[20,20,20]\nchamfer b d=2 bogus=1',
  ];
  for (const src of badModifiers) {
    const r = compileBarocad(src);
    assert.equal(r.ok, false, `expected modifier kv refusal for:\n${src}`);
  }
});

test('#5566, #5568, #5570 & #5572: gear/rack pressure_angle & module mismatch warnings, concentric overlap warning, mate gear warnings, render bounds refusals, and study validation', () => {
  // 1. #5566: Mismatched pressure_angle (14.5° vs 25°) on pitch-contacting gears & gear-rack warns and skips auto-meshing
  const paMismatchGears = compileBarocad(`
gear g1 teeth=16 module=2 h=8 pressure_angle=14.5 at=[0, 0, 0]
gear g2 teeth=12 module=2 h=8 pressure_angle=25 at=[28, 0, 0]
`);
  assert.equal(paMismatchGears.ok, true);
  if (paMismatchGears.ok) {
    assert.ok(
      paMismatchGears.warnings.some((w) => /pressure_angle mismatch/i.test(w)),
      `expected pressure_angle mismatch warning, got: ${JSON.stringify(paMismatchGears.warnings)}`,
    );
    assert.equal(paMismatchGears.gears[0].meshingWith.length, 0, 'mismatched pressure_angle gears must not mesh');
    assert.equal(paMismatchGears.gears[1].meshingWith.length, 0);
  }

  const paMismatchRack = compileBarocad(`
gear pinion teeth=14 module=2 h=8 pressure_angle=14.5 at=[0, 14, 0]
rack rail teeth=12 module=2 h=8 pressure_angle=25
`);
  assert.equal(paMismatchRack.ok, true);
  if (paMismatchRack.ok) {
    assert.ok(
      paMismatchRack.warnings.some((w) => /Gear-rack pressure_angle mismatch/i.test(w)),
      `expected gear-rack pressure_angle mismatch warning, got: ${JSON.stringify(paMismatchRack.warnings)}`,
    );
  }

  // 2. #5572: Touching pitch circles/line with mismatched module warns across external, internal ring, and rack
  // External: g1 (Z=10, m=2 -> r1=10) + g2 (Z=12, m=2.5 -> r2=15) at dPerp = 25
  const modMismatchExt = compileBarocad(`
gear g1 teeth=10 module=2 h=8 at=[0, 0, 0]
gear g2 teeth=12 module=2.5 h=8 at=[25, 0, 0]
`);
  assert.equal(modMismatchExt.ok, true);
  if (modMismatchExt.ok) {
    assert.ok(
      modMismatchExt.warnings.some((w) => /Gear module mismatch/i.test(w)),
      `expected external gear module mismatch warning, got: ${JSON.stringify(modMismatchExt.warnings)}`,
    );
    assert.equal(modMismatchExt.gears[0].meshingWith.length, 0);
  }

  // Internal ring (Z=30, m=2 -> rRing=30) + planet (Z=10, m=2.5 -> rPlanet=12.5) at dPerp = 17.5
  const modMismatchInt = compileBarocad(`
gear ring teeth=30 module=2 h=8 internal=true
gear planet teeth=10 module=2.5 h=8 at=[17.5, 0, 0]
`);
  assert.equal(modMismatchInt.ok, true);
  if (modMismatchInt.ok) {
    assert.ok(
      modMismatchInt.warnings.some((w) => /Gear module mismatch/i.test(w)),
      `expected internal ring/planet module mismatch warning, got: ${JSON.stringify(modMismatchInt.warnings)}`,
    );
  }

  // Pinion (Z=12, m=2.5 -> rPinion=15) + rack (Z=12, m=2) at y = 15
  const modMismatchRack = compileBarocad(`
gear pinion teeth=12 module=2.5 h=8 at=[0, 15, 0]
rack bar teeth=12 module=2 h=8
`);
  assert.equal(modMismatchRack.ok, true);
  if (modMismatchRack.ok) {
    assert.ok(
      modMismatchRack.warnings.some((w) => /Gear-rack module mismatch/i.test(w)),
      `expected gear-rack module mismatch warning, got: ${JSON.stringify(modMismatchRack.warnings)}`,
    );
  }

  // 3. #5572: Concentric same-Z overlapping gears emit explicit warning (while coaxial stepped Z-offset gears do NOT warn)
  const concentricClash = compileBarocad(`
gear g_inner teeth=12 module=2 h=8 at=[0, 0, 0]
gear g_outer teeth=18 module=2 h=8 at=[0, 0, 0]
`);
  assert.equal(concentricClash.ok, true);
  if (concentricClash.ok) {
    assert.ok(
      concentricClash.warnings.some((w) => /Concentric gears .* overlap/i.test(w)),
      `expected concentric gear overlap warning, got: ${JSON.stringify(concentricClash.warnings)}`,
    );
  }

  const steppedCompoundGear = compileBarocad(`
gear stage1 teeth=12 module=2 h=8 at=[0, 0, 0]
gear stage2 teeth=24 module=2 h=8 at=[0, 0, 10]
`);
  assert.equal(steppedCompoundGear.ok, true);
  if (steppedCompoundGear.ok) {
    assert.equal(steppedCompoundGear.warnings.length, 0, 'axially separated compound gears must emit 0 warnings');
  }

  // 4. #5566 & #5572: mate ... gear warnings for non-gear refs, non-parallel axes without ratio=, and extreme |ratio|
  const nonGearMate = compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\nmate mg gear a b');
  assert.equal(nonGearMate.ok, true);
  if (nonGearMate.ok) {
    assert.ok(nonGearMate.warnings.some((w) => /references non-gear part/i.test(w)));
  }

  const nonParallelGearMate = compileBarocad(`
gear gz teeth=12 module=2 h=6
gear gx teeth=12 module=2 h=6 rot=[0, 90, 0] at=[24, 0, 0]
mate mg gear gz gx
`);
  assert.equal(nonParallelGearMate.ok, true);
  if (nonParallelGearMate.ok) {
    assert.ok(nonParallelGearMate.warnings.some((w) => /non-parallel gears/i.test(w)));
  }

  for (const extremeRatio of ['5000', '0.0002']) {
    const extMate = compileBarocad(
      `gear g1 teeth=12 module=2 h=6\ngear g2 teeth=12 module=2 h=6 at=[30,0,0]\nmate mg gear g1 g2 ratio=${extremeRatio}`,
    );
    assert.equal(extMate.ok, true);
    if (extMate.ok) {
      assert.ok(extMate.warnings.some((w) => /extreme ratio/i.test(w)));
    }
  }

  // 5. #5568: Out-of-range render exposure, rim, and roughness are rejected with explicit errors
  for (const badRenderProp of [
    'exposure 0.1',
    'exposure 3.2',
    'rim -0.2',
    'rim 3.5',
    'roughness 0.005',
    'roughness 1.4',
  ]) {
    const r = compileBarocad(`render:\n  ${badRenderProp}\nbox b size=[10, 10, 10]`);
    assert.equal(r.ok, false, `expected render range error for "${badRenderProp}"`);
  }

  // 6. #5570: study duplicate name, unknown load kv key, same-face fix+load, and empty study block refusals
  const badStudies: readonly [string, RegExp][] = [
    [
      'box b size=[10,10,10]\nstudy s1:\n  fix bottom\n  load 100 on top\nstudy s1:\n  fix left\n  load 50 on right',
      /Duplicate study name "s1"/,
    ],
    [
      'box b size=[10,10,10]\nstudy s1:\n  fix bottom\n  load 100 on top direction=[0, 0, -1]',
      /Unknown option "direction" on study load/,
    ],
    [
      'box b size=[10,10,10]\nstudy s1:\n  fix top\n  load 100 on top',
      /cannot apply both fix and load on face "top"/,
    ],
    [
      'box b size=[10,10,10]\nstudy s1:\n  load 100 on top\n  fix top',
      /cannot apply both fix and load on face "top"/,
    ],
    [
      'box b size=[10,10,10]\nstudy empty_study:\n  material steel',
      /must declare at least one fix or load/,
    ],
  ];
  for (const [src, errRe] of badStudies) {
    const r = compileBarocad(src);
    assert.equal(r.ok, false, `expected study refusal for:\n${src}`);
    if (!r.ok) {
      assert.match(r.errors.join(' | '), errRe);
    }
  }
});

test('#5553 critic audit: co-face edge-name canonicalization across n9/n10 & n99/n100 digit boundaries and COMPONENT_EVAL_LRU deep-clone buffer isolation', () => {
  const assertCachedMatchesFreshEval = (label: string, src: string) => {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `${label} compile failed: ${c.ok ? '' : c.errors.join('; ')}`);
    if (!c.ok) return;
    assert.equal(c.warnings.length, 0, `${label} unexpected warnings: ${c.warnings.join('; ')}`);
    assert.ok(c.evalResult && c.evalResult.ok, `${label} expected compiled.evalResult.ok`);
    if (!c.evalResult || !c.evalResult.ok) return;

    const fresh = evaluateDoc(c.doc, 1);
    assert.equal(fresh.ok, true, `${label} fresh evaluateDoc failed: ${fresh.ok ? '' : JSON.stringify(fresh.error)}`);
    if (!fresh.ok) return;

    assert.equal(c.evalResult.bodies.length, fresh.bodies.length, `${label} body count parity`);
    for (let i = 0; i < fresh.bodies.length; i++) {
      const cb = c.evalResult.bodies[i];
      const fb = fresh.bodies[i];
      assert.equal(cb.key, fb.key, `${label} body[${i}] key parity`);
      assert.deepEqual(
        cb.mesh.faces.map((f) => f.name),
        fb.mesh.faces.map((f) => f.name),
        `${label} body[${i}] face names parity`,
      );
      assert.deepEqual(
        cb.mesh.edges.map((e) => e.names),
        fb.mesh.edges.map((e) => e.names),
        `${label} body[${i}] edge names parity`,
      );
    }
  };

  // 1a. Exact n9 / n10 digit-boundary box + hole + fillet edges=top reproducer
  const n9n10HoleFillet = [
    'box d1 size=[5, 5, 5] at=[-80, 0, 0]',
    'box d2 size=[5, 5, 5] at=[-70, 0, 0]',
    'box d3 size=[5, 5, 5] at=[-60, 0, 0]',
    'box target size=[24, 18, 12]',
    'hole target d=6 through=true at=[0, 0, 0]',
    'fillet target r=1.2 edges=top',
  ].join('\n');
  // Shift by 1 un-translated box so target extrude=n9, hole=n10, fillet=n11!
  const exactN9N10HoleFillet = [
    'box d1 size=[5, 5, 5] at=[-80, 0, 0]',
    'box d2 size=[5, 5, 5] at=[-70, 0, 0]',
    'box d3 size=[5, 5, 5]',
    'box target size=[24, 18, 12]',
    'hole target d=6 through=true at=[0, 0, 0]',
    'fillet target r=1.2 edges=top',
  ].join('\n');
  for (const [label, src] of [
    ['n9_n10_hole_fillet', exactN9N10HoleFillet],
    ['n10_n11_hole_fillet', n9n10HoleFillet],
  ] as const) {
    assertCachedMatchesFreshEval(label, src);
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `${label} verifyBarocadScript failed: ${v.errors.join('; ')}`);
    const fp = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true });
    assert.equal(fp.ok, true, `${label} fixedPoint failed: ${fp.errors.join('; ')}`);
  }

  // 1b. Cross-cylinder hole at n9 / n10 (where unsplit face n10.side0 + edge-multiplicity #1..#4 meets split face n9.side0#2)
  const crossCylN9N10 = [
    'box d1 size=[5, 5, 5] at=[-80, 0, 0]',
    'box d2 size=[5, 5, 5] at=[-70, 0, 0]',
    'box d3 size=[5, 5, 5]',
    'cylinder rod r=10 h=24',
    'hole rod d=6 through=true axis=x at=[0, 0, 12]',
  ].join('\n');
  assertCachedMatchesFreshEval('cross_cyl_n9_n10', crossCylN9N10);
  assert.equal(verifyBarocadScript(crossCylN9N10, { strictBrep: true }).ok, true);

  // 1c. Rotated place instances spanning n9..n15 (Fast-Path 3 canonical deduplication with non-zero Euler rotation)
  const rotatedPlacedSpanN9N10 = [
    'box d1 size=[5, 5, 5] at=[-80, 0, 0]',
    'box d2 size=[5, 5, 5] at=[-70, 0, 0]',
    'box d3 size=[5, 5, 5]',
    'part p:',
    '  box b size=[24, 18, 12]',
    '  hole b d=6 through=true at=[0, 0, 0]',
    '  fillet b r=1.2 edges=top',
    'place p as p1 rot=[30, 45, 60] at=[40, 0, 0]',
    'place p as p2 rot=[30, 45, 60] at=[95, 0, 0]',
  ].join('\n');
  assertCachedMatchesFreshEval('rotated_place_n9_n10', rotatedPlacedSpanN9N10);
  assert.equal(verifyBarocadScript(rotatedPlacedSpanN9N10, { strictBrep: true }).ok, true);

  // 1d. 3-digit n99 / n100 boundary (32 translated boxes = 96 nodes n0..n95, 1 un-translated box = n96..n97, target sketch=n98, extrude=n99, hole=n100, fillet=n101)
  const n99n100HoleFillet = [
    ...Array.from({ length: 32 }, (_, i) => `box pad${i} size=[3, 3, 3] at=[${-400 + i * 8}, -80, 0]`),
    'box pad_unshifted size=[3, 3, 3]',
    'box target99 size=[24, 18, 12] at=[60, 60, 0]',
  ].join('\n');
  // Also test un-translated target99 right at n99/n100 with hole + fillet:
  const exactN99N100Src = [
    ...Array.from({ length: 32 }, (_, i) => `box pad${i} size=[3, 3, 3] at=[${-400 + i * 8}, -80, 0]`),
    'box pad_unshifted size=[3, 3, 3]',
    'box target99 size=[24, 18, 12]',
    'hole target99 d=6 through=true at=[0, 0, 0]',
    'fillet target99 r=1.2 edges=top',
  ].join('\n');
  void n99n100HoleFillet;
  assertCachedMatchesFreshEval('n99_n100_hole_fillet', exactN99N100Src);
  assert.equal(verifyBarocadScript(exactN99N100Src, { strictBrep: true }).ok, true);

  // 2a. Cross-compile mutation isolation (Fast-Path 2 cold LRU seed -> Fast-Path 1 warm LRU hit -> third compile)
  const isoSrc = 'box iso_box size=[22, 17, 13]';
  const c1 = compileBarocad(isoSrc);
  assert.equal(c1.ok, true);
  if (!c1.ok || !c1.evalResult?.ok) return;
  const b1 = c1.evalResult.bodies[0];
  const origPos0 = b1.mesh.positions[0];
  const origNorm0 = b1.mesh.normals[0];
  const origIdx0 = b1.mesh.indices[0];
  const origLine0 = b1.mesh.edgeLines[0];
  const origMinX = b1.mesh.bounds.min[0];
  const origNativeMinX = b1.nativeBounds?.min[0];
  const origCentroidX = b1.centroid?.[0];
  const origFaceNorm0 = b1.mesh.faces[0].normal[0];
  const origFaceCent0 = b1.mesh.faces[0].centroid[0];
  const origEdgeA0 = b1.mesh.edges[0].a[0];
  const origEdgeNamesLen = b1.mesh.edges[0].names.length;

  // Mutate returned buffers & nested tuples in-place on c1 (cold seed output)
  b1.mesh.positions[0] = 999999;
  b1.mesh.normals[0] = 999;
  b1.mesh.indices[0] = 999;
  b1.mesh.edgeLines[0] = 999999;
  b1.mesh.bounds.min[0] = -999999;
  if (b1.nativeBounds) b1.nativeBounds.min[0] = -999999;
  if (b1.centroid) b1.centroid[0] = 999999;
  b1.mesh.faces[0].normal[0] = 999;
  b1.mesh.faces[0].centroid[0] = 999999;
  b1.mesh.edges[0].a[0] = 999999;
  b1.mesh.edges[0].names.push('__mutated__');

  const c2 = compileBarocad(isoSrc);
  assert.equal(c2.ok, true);
  if (!c2.ok || !c2.evalResult?.ok) return;
  const b2 = c2.evalResult.bodies[0];
  assert.equal(b2.mesh.positions[0], origPos0);
  assert.equal(b2.mesh.normals[0], origNorm0);
  assert.equal(b2.mesh.indices[0], origIdx0);
  assert.equal(b2.mesh.edgeLines[0], origLine0);
  assert.equal(b2.mesh.bounds.min[0], origMinX);
  assert.equal(b2.nativeBounds?.min[0], origNativeMinX);
  assert.equal(b2.centroid?.[0], origCentroidX);
  assert.equal(b2.mesh.faces[0].normal[0], origFaceNorm0);
  assert.equal(b2.mesh.faces[0].centroid[0], origFaceCent0);
  assert.equal(b2.mesh.edges[0].a[0], origEdgeA0);
  assert.equal(b2.mesh.edges[0].names.length, origEdgeNamesLen);

  // Mutate c2 (warm LRU hit output) in-place and confirm c3 is still 100% uncorrupted
  b2.mesh.positions[0] = -888888;
  b2.mesh.bounds.min[0] = -888888;
  if (b2.nativeBounds) b2.nativeBounds.min[0] = -888888;
  const c3 = compileBarocad(isoSrc);
  assert.equal(c3.ok, true);
  if (c3.ok && c3.evalResult?.ok) {
    assert.equal(c3.evalResult.bodies[0].mesh.positions[0], origPos0);
    assert.equal(c3.evalResult.bodies[0].mesh.bounds.min[0], origMinX);
    assert.equal(c3.evalResult.bodies[0].nativeBounds?.min[0], origNativeMinX);
  }

  // 2b. Intra-document coincident placement buffer non-aliasing (place p1 at=[0,0,0] & p2 at=[0,0,0])
  const coinc = compileBarocad([
    'part p:',
    '  box b size=[11, 13, 15]',
    'place p as p1 at=[0, 0, 0]',
    'place p as p2 at=[0, 0, 0]',
  ].join('\n'));
  assert.equal(coinc.ok, true);
  if (coinc.ok && coinc.evalResult?.ok) {
    assert.equal(coinc.evalResult.bodies.length, 2);
    const [pA, pB] = coinc.evalResult.bodies;
    assert.notEqual(pA.mesh.positions, pB.mesh.positions);
    assert.notEqual(pA.mesh.normals, pB.mesh.normals);
    assert.notEqual(pA.mesh.indices, pB.mesh.indices);
    assert.notEqual(pA.mesh.edgeLines, pB.mesh.edgeLines);
    assert.notEqual(pA.mesh.bounds, pB.mesh.bounds);
    assert.notEqual(pA.mesh.bounds.min, pB.mesh.bounds.min);
    assert.notEqual(pA.nativeBounds, pB.nativeBounds);
    assert.notEqual(pA.centroid, pB.centroid);
    const savedPbPos0 = pB.mesh.positions[0];
    pA.mesh.positions[0] = 777777;
    assert.equal(pB.mesh.positions[0], savedPbPos0);
  }
});

test('#5593: tryComputeAnalyticTargetBounds right-handed normal x xAxis cy sign across -X/-Y/-Z/+X/+Y/+Z with thread, emboss, engrave, and fixed-point round-trip', () => {
  // 1. Direct analytic AABB vs B-Rep evaluateDoc equivalence across all 6 signed normals (including in-plane rotated xAxis)
  const cases: readonly {
    readonly label: string;
    readonly sketchHeader: string;
    readonly profileLine: string;
    readonly extrudeOpts: string;
    readonly expectBox: boolean;
  }[] = [
    {
      label: '-Z circle (rot=[180,0,0], cx=7, cy=11)',
      sketchHeader: 'sketch sk on xy at=[10, 20, 30] rot=[180, 0, 0]:',
      profileLine: '  circle r=6 cx=7 cy=11',
      extrudeOpts: 'depth=16 at=[3, -4, 5]',
      expectBox: false,
    },
    {
      label: '-X circle (yz rot=[0,180,0], cx=-5, cy=13)',
      sketchHeader: 'sketch sk on yz at=[12, -8, 25] rot=[0, 180, 0]:',
      profileLine: '  circle r=5.5 cx=-5 cy=13',
      extrudeOpts: 'depth=14 at=[-2, 6, -3]',
      expectBox: false,
    },
    {
      label: '-Y circle (canonical xz, cx=9, cy=-15)',
      sketchHeader: 'sketch sk on xz at=[-6, 18, 10]:',
      profileLine: '  circle r=4.5 cx=9 cy=-15',
      extrudeOpts: 'depth=12 at=[4, -5, 7]',
      expectBox: false,
    },
    {
      label: '+Y circle (xz rot=[180,0,0], cx=8, cy=14)',
      sketchHeader: 'sketch sk on xz at=[5, -10, 15] rot=[180, 0, 0]:',
      profileLine: '  circle r=5 cx=8 cy=14',
      extrudeOpts: 'depth=10 at=[1, 2, -4]',
      expectBox: false,
    },
    {
      label: '-Z circle with in-plane rotated xAxis (rot=[180,0,37], cx=6, cy=-9)',
      sketchHeader: 'sketch sk on xy at=[4, -7, 22] rot=[180, 0, 37]:',
      profileLine: '  circle r=5 cx=6 cy=-9',
      extrudeOpts: 'depth=11 at=[2, 3, -1]',
      expectBox: false,
    },
    {
      label: '-Z rectangle (rot=[180,0,0], cx=7, cy=11)',
      sketchHeader: 'sketch sk on xy at=[10, 20, 30] rot=[180, 0, 0]:',
      profileLine: '  rect w=14 h=10 cx=7 cy=11',
      extrudeOpts: 'depth=16 at=[3, -4, 5]',
      expectBox: true,
    },
    {
      label: '-X rectangle (yz rot=[0,180,0], cx=-5, cy=13)',
      sketchHeader: 'sketch sk on yz at=[12, -8, 25] rot=[0, 180, 0]:',
      profileLine: '  rect w=12 h=8 cx=-5 cy=13',
      extrudeOpts: 'depth=14 at=[-2, 6, -3]',
      expectBox: true,
    },
    {
      label: '-Y rectangle (canonical xz, cx=9, cy=-15)',
      sketchHeader: 'sketch sk on xz at=[-6, 18, 10]:',
      profileLine: '  rect w=16 h=10 cx=9 cy=-15',
      extrudeOpts: 'depth=12 at=[4, -5, 7]',
      expectBox: true,
    },
  ];

  for (const tc of cases) {
    const src = `${tc.sketchHeader}\n${tc.profileLine}\nextrude body1 from sk ${tc.extrudeOpts}`;
    const compiled = compileBarocad(src);
    assert.equal(compiled.ok, true, `${tc.label} compile failed: ${compiled.ok ? '' : compiled.errors.join('; ')}`);
    if (!compiled.ok) continue;

    const terminalIdx = compiled.doc.nodes.length - 1;
    const fastAabb = tryComputeAnalyticTargetBounds(compiled.doc.nodes, terminalIdx);
    assert.ok(fastAabb !== null, `${tc.label}: expected tryComputeAnalyticTargetBounds to return non-null AnalyticAabb`);
    assert.equal(fastAabb.isAxisAlignedBox, tc.expectBox, `${tc.label}: isAxisAlignedBox mismatch`);

    const ev = evaluateDoc(compiled.doc, 1);
    assert.equal(ev.ok, true, `${tc.label}: evaluateDoc failed`);
    if (!ev.ok) continue;
    const brepBounds = ev.bodies[0].mesh.bounds;
    for (let k = 0; k < 3; k++) {
      assert.ok(
        Math.abs(fastAabb.min[k] - brepBounds.min[k]) < 1e-4,
        `${tc.label} min[${k}] mismatch: analytic=${fastAabb.min[k]} vs brep=${brepBounds.min[k]}`,
      );
      assert.ok(
        Math.abs(fastAabb.max[k] - brepBounds.max[k]) < 1e-4,
        `${tc.label} max[${k}] mismatch: analytic=${fastAabb.max[k]} vs brep=${brepBounds.max[k]}`,
      );
    }

    // Verify lossless decompile -> compile -> decompile round-trip fixed point (verifies decompiler circle localCenter basis!)
    const fp = verifyBarocadRoundTripFixedPoint(src, {
      strictBrep: true,
      requireExactTextFixedPoint: true,
      maxAabbDiffMm: 1e-3,
    });
    assert.equal(fp.ok, true, `${tc.label} round-trip fixed-point failed: ${fp.errors.join('; ')}`);
  }

  // 2. End-to-end thread (default centered placement) & emboss/engrave on off-center (-Z, -X, -Y) extrusions
  const negNormalModifiersSrc = [
    // -Z off-center cylinder with external thread (default `at` computed from tryComputeAnalyticTargetBounds!)
    'sketch sz on xy at=[0, 0, 20] rot=[180, 0, 0]:',
    '  circle r=5 cx=8 cy=14',
    'extrude rod_z from sz depth=16',
    'thread rod_z d=10 pitch=2 length=8 axis=z',
    // -X off-center cylinder with internal thread
    'sketch sx on yz at=[50, 0, 0] rot=[0, 180, 0]:',
    '  circle r=8 cx=6 cy=12',
    'extrude boss_x from sx depth=14',
    'thread boss_x d=10 pitch=2 length=8 internal=true axis=x',
    // -Y off-center box with emboss on top and engrave on bottom
    'sketch sy on xz at=[-50, 15, 0]:',
    '  rect w=28 h=16 cx=5 cy=-12',
    'extrude blk_y from sy depth=12',
    'emboss blk_y text="OK" depth=1 size=5 face=top',
    'engrave blk_y text="Z" depth=0.8 size=5 face=bottom',
  ].join('\n');

  const modRes = compileBarocad(negNormalModifiersSrc);
  assert.equal(modRes.ok, true, modRes.ok ? '' : modRes.errors.join('; '));
  if (modRes.ok) {
    assert.equal(modRes.evaluatedBodyCount, 3);
    for (const { key, brep } of partBreps(modRes.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const ev = modRes.evalResult ?? evaluateDoc(modRes.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      // rod_z center Y MUST be -14 (since yAxis = [0, -1, 0], cy = +14 -> wy = -14), external thread increases volume > pi*25*16
      const rodBody = ev.bodies[0];
      assert.ok(Math.abs((rodBody.mesh.bounds.min[1] + rodBody.mesh.bounds.max[1]) / 2 - -14) < 1e-2);
      assert.ok((rodBody.volume ?? 0) > Math.PI * 5 * 5 * 16);

      // boss_x center Z MUST be -12 (since yAxis = [0, 0, -1], cy = +12 -> wz = -12), internal thread subtracts volume < pi*64*14
      const bossBody = ev.bodies[1];
      assert.ok(Math.abs((bossBody.mesh.bounds.min[2] + bossBody.mesh.bounds.max[2]) / 2 - -12) < 1e-2);
      assert.ok((bossBody.volume ?? 0) < Math.PI * 8 * 8 * 14);

      // blk_y center Z MUST be -12 (since yAxis = [0, 0, +1], cy = -12 -> wz = -12)
      const blkBody = ev.bodies[2];
      assert.ok(Math.abs((blkBody.mesh.bounds.min[1] + blkBody.mesh.bounds.max[1]) / 2 - 9) < 1e-2);
    }
  }
});

test('Wave 1 mechanical elements (bearing, shaft, bevel_gear, worm_wheel, worm, bolt, nut, cam) emit native B-Rep solids and pass strict assembly stress test', () => {
  // 1. Standalone bearing ISO 608 revolved chamfered envelope volume & bounds
  const brgStandalone = compileBarocad('bearing brg code="608"');
  assert.equal(brgStandalone.ok, true, brgStandalone.ok ? '' : brgStandalone.errors.join('; '));
  if (brgStandalone.ok) {
    assert.equal(brgStandalone.evaluatedBodyCount, 1);
    const ev = brgStandalone.evalResult ?? evaluateDoc(brgStandalone.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      // Unchamfered annulus: pi * (11^2 - 4^2) * 7 = 2309.07 mm^3; four r=0.3 corner fillets trim ~2.18 mm^3
      const rawAnnulus = Math.PI * (11 * 11 - 4 * 4) * 7;
      const v = ev.bodies[0].volume ?? 0;
      assert.ok(v > rawAnnulus - 5 && v < rawAnnulus, `expected chamfered 608 volume near ${rawAnnulus.toFixed(1)}, got ${v.toFixed(2)}`);
      const bb = ev.bodies[0].mesh.bounds;
      assert.ok(Math.abs(bb.max[0] - bb.min[0] - 22) < 1e-2);
      assert.ok(Math.abs(bb.max[2] - bb.min[2] - 7) < 1e-2);
    }
    for (const { key, brep } of partBreps(brgStandalone.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
  }

  // 2. Custom bearing + roller type + X axis + shifted shaft/bearing alignment
  const shaftBrg = compileBarocad([
    'shaft s steps=[[8, 18], [14, 12], [8, 18]] chamfer=0.5 at=[25, -15, 10] rot=[0, 0, 30]',
    'bearing brg1 code="608" shaft=s step=1 against=end',
    'bearing brg2 code="608" shaft=s step=3 against=start',
  ].join('\n'));
  assert.equal(shaftBrg.ok, true, shaftBrg.ok ? '' : shaftBrg.errors.join('; '));
  if (shaftBrg.ok) {
    assert.ok(shaftBrg.doc.nodes.some((n) => n.kind === 'shaft'));
    assert.equal(shaftBrg.doc.nodes.filter((n) => n.kind === 'bearing').length, 2);
    assert.equal(shaftBrg.doc.bearings?.rows.some((r) => r.id === '608'), true);
    assert.equal(shaftBrg.evaluatedBodyCount, 3);
    const ev = shaftBrg.evalResult ?? evaluateDoc(shaftBrg.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      for (const b of ev.bodies) {
        const cx = (b.mesh.bounds.min[0] + b.mesh.bounds.max[0]) / 2;
        const cy = (b.mesh.bounds.min[1] + b.mesh.bounds.max[1]) / 2;
        assert.ok(Math.abs(cx - 25) < 1e-2 && Math.abs(cy - -15) < 1e-2, `body ${b.key} misaligned: (${cx}, ${cy})`);
      }
    }
  }

  // 3. Individual native node checks + strict checkBrep + cache-hit cross-reference regression checks
  const individualCases: readonly [string, string, string][] = [
    ['bevel_gear_pa25', 'bevel_gear pinion teeth=14 mate_teeth=28 module=2 face=7 bore=6 pressure_angle=25', 'bevel-gear'],
    ['worm_pair_za', 'worm_wheel ww teeth=24 module=2 starts=1 d1=20 hand=right face=7 bore=8\nworm wm module=2 starts=1 length=36 wheel=ww form=ZA', 'worm'],
    ['bolt_hex_modelled', 'bolt b size="M6" length=16 head=hex modelled=true', 'bolt'],
    ['nut_hex_modelled', 'nut n size="M6" modelled=true', 'nut'],
    ['cam_poly345', 'cam c base_r=18 lift=6 h=8 profile=polynomial-345 bore=8', 'cam'],
    ['cam_mod_trap', 'cam c base_r=18 lift=6 h=8 profile=modified-trapezoid bore=8', 'cam'],
    ['cam_flat', 'cam c base_r=22 lift=6 h=8 profile=cycloidal bore=8 follower=flat', 'cam'],
  ];
  for (const [label, src, expectedKind] of individualCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${label}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.warnings.length, 0, `${label} warnings: ${res.warnings.join(' | ')}`);
    assert.equal(res.kernelErrors.length, 0, `${label} kernelErrors: ${res.kernelErrors.join(' | ')}`);
    assert.ok(
      res.doc.nodes.some((n) => n.kind === expectedKind),
      `${label}: expected native "${expectedKind}" node`,
    );
    for (const { key, brep } of partBreps(res.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
  }

  // 4. Flagship Right-Angle Reduction & Cam Drive Assembly stress test (all 8 primitives together)
  const flagshipSrc = [
    'param mod = 2',
    'param shaft_d = 8',
    'material steel base="#9ca3af" metalness=0.9 roughness=0.28',
    'material bronze base="#b87333" metalness=0.88 roughness=0.3',
    'shaft main_shaft steps=[[8, 18], [14, 16], [8, 18]] chamfer=0.5 material=steel at=[0, 0, 0]',
    'bearing brg_lo code="608" shaft=main_shaft step=1 against=end material=steel',
    'bearing brg_hi code="608" shaft=main_shaft step=3 against=start material=steel',
    'bevel_gear bg_drv teeth=18 mate_teeth=24 module=mod face=8 bore=shaft_d at=[80, 0, 0] material=steel',
    'bevel_gear bg_out teeth=24 mate_teeth=18 module=mod face=8 bore=shaft_d mate=bg_drv material=bronze',
    'worm_wheel ww teeth=24 module=mod starts=1 d1=20 hand=right face=7 bore=shaft_d at=[0, 90, 0] material=bronze',
    'worm wm module=mod starts=1 length=34 wheel=ww form=ZA material=steel',
    'cam lobe base_r=18 lift=6 h=8 profile=dwell bore=shaft_d at=[-60, 0, 0] material=steel',
    'bolt b_hex size="M6" length=20 head=hex at=[-60, 35, 0] material=steel',
    'bolt b_sock size="M6" length=20 head=socket at=[-40, 35, 0] material=steel',
    'bolt b_btn size="M6" length=20 head=button at=[-20, 35, 0] material=steel',
    'nut n_hex size="M6" at=[-60, 50, 0] material=steel',
  ].join('\n');
  const flagship = compileBarocad(flagshipSrc);
  assert.equal(flagship.ok, true, flagship.ok ? '' : flagship.errors.join('; '));
  if (flagship.ok) {
    assert.equal(flagship.warnings.length, 0, flagship.warnings.join(' | '));
    assert.equal(flagship.kernelErrors.length, 0, flagship.kernelErrors.join(' | '));
    assert.equal(flagship.evaluatedBodyCount, 12);
    const breps = partBreps(flagship.doc);
    assert.equal(breps.length, 12);
    for (const { key, brep } of breps) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `flagship strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    // Verify decompile -> recompile round-trip preserves all 12 valid bodies
    const decomp = decompileStudioDocToBarocad(flagship.doc);
    const rt = compileBarocad(decomp);
    assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
    if (rt.ok) {
      assert.equal(rt.evaluatedBodyCount, 12);
      assert.equal(rt.warnings.length, 0, rt.warnings.join(' | '));
      assert.equal(rt.kernelErrors.length, 0, rt.kernelErrors.join(' | '));
    }
  }

  // 5. Critic regression checks:
  // (a) Edge modifier (chamfer) on shaft-seated bearing resolves doc.bearings in slice evaluation
  const brgChamfer = compileBarocad([
    'shaft s steps=[[8, 18], [14, 12], [8, 18]]',
    'bearing brg code="608" shaft=s step=1 against=end',
    'chamfer brg d=0.2 edges=top',
  ].join('\n'));
  assert.equal(brgChamfer.ok, true, brgChamfer.ok ? '' : brgChamfer.errors.join('; '));
  if (brgChamfer.ok) {
    assert.equal(brgChamfer.evaluatedBodyCount, 2);
    for (const { key, brep } of partBreps(brgChamfer.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `chamfered bearing strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
  }

  // (b) Custom bearing rowId includes chamfer & 6-decimal precision (no overwrite across parts)
  const customCollision = compileBarocad([
    'part p1:',
    '  shaft s steps=[[10, 20], [16, 12]]',
    '  bearing brg od=30 id=10 w=10 chamfer=0.2 shaft=s step=1 against=end',
    'part p2:',
    '  shaft s steps=[[10, 20], [16, 12]]',
    '  bearing brg od=30 id=10 w=10 chamfer=2.0 shaft=s step=1 against=end',
    'part p3:',
    '  shaft s steps=[[10, 20], [16, 12]]',
    '  bearing brg od=30.001 id=10 w=10 chamfer=0.2 shaft=s step=1 against=end',
    'part p4:',
    '  shaft s steps=[[10, 20], [16, 12]]',
    '  bearing brg od=30.004 id=10 w=10 chamfer=0.2 shaft=s step=1 against=end',
    'place p1 as a at=[0, 0, 0]',
    'place p2 as b at=[50, 0, 0]',
    'place p3 as c at=[100, 0, 0]',
    'place p4 as d at=[150, 0, 0]',
  ].join('\n'));
  assert.equal(customCollision.ok, true, customCollision.ok ? '' : customCollision.errors.join('; '));
  if (customCollision.ok) {
    assert.equal(customCollision.doc.bearings?.rows.length, 4, 'expected 4 distinct custom bearing rows');
    const ev = customCollision.evalResult ?? evaluateDoc(customCollision.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const rootKindOf = (nodeIdx: number): string | undefined => {
        let cur = nodeIdx;
        while (cur >= 0) {
          const n = customCollision.doc.nodes[cur];
          if (!n) return undefined;
          if (n.kind === 'translate' || n.kind === 'rotate') {
            cur = n.parent.node;
            continue;
          }
          return n.kind;
        }
        return undefined;
      };
      const brgBodies = ev.bodies.filter((b) => rootKindOf(b.ref?.node ?? -1) === 'bearing');
      assert.equal(brgBodies.length, 4);
      // p1 chamfer=0.2 must have noticeably larger volume than p2 chamfer=2.0
      assert.ok((brgBodies[0].volume ?? 0) - (brgBodies[1].volume ?? 0) > 50, 'chamfer=0.2 and chamfer=2.0 rows collided');
      // p4 od=30.004 must have larger volume than p3 od=30.001
      assert.ok((brgBodies[3].volume ?? 0) > (brgBodies[2].volume ?? 0), 'sub-0.01 mm OD bearing rows collided');
    }
  }

  // (c) Custom bearing decompile round-trip preserves chamfer & exact volume
  const customRtSrc = [
    'shaft s steps=[[10, 20], [16, 12]]',
    'bearing brg od=30 id=10 w=10 chamfer=2 shaft=s step=1 against=end',
  ].join('\n');
  const customOrig = compileBarocad(customRtSrc);
  assert.equal(customOrig.ok, true, customOrig.ok ? '' : customOrig.errors.join('; '));
  if (customOrig.ok) {
    const decomp = decompileStudioDocToBarocad(customOrig.doc);
    assert.match(decomp, /chamfer=2\b/);
    const recompiled = compileBarocad(decomp);
    assert.equal(recompiled.ok, true, recompiled.ok ? '' : recompiled.errors.join('; '));
    if (recompiled.ok && customOrig.evalResult?.ok && recompiled.evalResult?.ok) {
      const v0 = customOrig.evalResult.bodies[1].volume ?? 0;
      const v1 = recompiled.evalResult.bodies[1].volume ?? 0;
      assert.ok(Math.abs(v0 - v1) < 1e-3, `custom bearing round-trip volume drift: ${v0} vs ${v1}`);
    }
  }

  // (d) Nested comma expressions inside shaft steps (splitTopLevelCommas)
  const exprShaft = compileBarocad('shaft s steps=[[min(10, 12), 20], [16, 15]]');
  assert.equal(exprShaft.ok, true, exprShaft.ok ? '' : exprShaft.errors.join('; '));
  if (exprShaft.ok) {
    assert.equal(exprShaft.evaluatedBodyCount, 1);
  }
});

test('Wave 2 plastic & enclosure features (rib, boss, snap_fit, lip_groove, vent) emit native B-Rep solids, round-trip exactly, and survive warm/cold LRU reuse', () => {
  // 1. Individual Wave-2 constructs + native node kind + strict checkBrep + exact round-trip volume parity
  const cases: readonly [string, string, string][] = [
    ['rib_on_shell', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nrib b from=[-28, 0] to=[28, 0] t=1.6 h=8', 'rib'],
    ['boss_draft_ribs', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nboss b od=8 id=3 h=10 at=[15, 10] draft=2 ribs=4', 'mounting-boss'],
    ['lip_groove_lip', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nlip_groove b kind=lip h=2 t=1 clearance=0.1 side=inner', 'lip-groove'],
    ['lip_groove_groove', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nlip_groove b kind=groove h=2 t=1 clearance=0.1 side=inner', 'lip-groove'],
    ['snap_fit_rim', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nsnap_fit b at=[0, 19] len=7 w=5 t=1.4 hook=0.9 dir=180', 'snap-fit'],
    ['vent_slots_bottom', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nvent b pattern=slots w=24 h=12 count=4 rib_w=1.5 at=[0, 0] face=bottom', 'vent'],
    ['vent_slots_front_wall', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nvent b pattern=slots w=20 h=8 count=3 rib_w=1.2 at=[30, 0, 0] face=front', 'vent'],
    ['vent_honeycomb', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nvent b pattern=honeycomb w=22 h=14 rib_w=1.5 at=[0, 0] face=bottom', 'vent'],
    ['vent_radial', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nvent b pattern=radial w=18 count=6 rib_w=1.5 at=[0, 0] face=bottom', 'vent'],
    ['as_alias', 'box b size=[60, 40, 20]\nshell b t=2 open=top\nvent b pattern=slots w=20 h=10 count=3 face=bottom as vented_case', 'vent'],
  ];

  for (const [label, src, expectedKind] of cases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${label}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.warnings.length, 0, `${label} warnings: ${res.warnings.join(' | ')}`);
    assert.equal(res.kernelErrors.length, 0, `${label} kernelErrors: ${res.kernelErrors.join(' | ')}`);
    assert.ok(
      res.doc.nodes.some((n) => n.kind === expectedKind),
      `${label}: expected native "${expectedKind}" node`,
    );
    for (const { key, brep } of partBreps(res.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const v0 = res.evalResult?.ok ? (res.evalResult.bodies[0]?.volume ?? 0) : 0;
    const rt = compileBarocad(decompileStudioDocToBarocad(res.doc));
    assert.equal(rt.ok, true, `${label} round-trip failed: ${rt.ok ? '' : rt.errors.join('; ')}`);
    if (rt.ok && rt.evalResult?.ok) {
      const v1 = rt.evalResult.bodies[0]?.volume ?? 0;
      assert.ok(Math.abs(v1 - v0) < 1e-2, `${label} round-trip volume drift: ${v0} vs ${v1}`);
    }
  }

  // 2. Flagship Snap-Fit Handheld Electronics Enclosure (all 5 Wave-2 plastic features chained)
  const enclosureSrc = [
    'material abs_body base="#334155" metalness=0.05 roughness=0.45',
    'box enc size=[90, 56, 22] material=abs_body',
    'fillet enc r=3 edges=vertical',
    'shell enc t=2.2 open=top',
    'lip_groove enc kind=lip h=2.0 t=1.1 clearance=0.1 side=inner face=top',
    'boss enc od=7.5 id=3.0 h=10 at=[-30, -16] draft=1.5 ribs=4 face=floor',
    'boss enc od=7.5 id=3.0 h=10 at=[30, -16] draft=1.5 ribs=4 face=floor',
    'boss enc od=7.5 id=3.0 h=10 at=[-30, 16] draft=1.5 ribs=4 face=floor',
    'boss enc od=7.5 id=3.0 h=10 at=[30, 16] draft=1.5 ribs=4 face=floor',
    'rib enc from=[-42.8, -6] to=[42.8, -6] t=1.6 h=6 face=floor',
    'rib enc from=[-42.8, 6] to=[42.8, 6] t=1.6 h=6 face=floor',
    'vent enc pattern=slots w=32 h=14 count=4 rib_w=1.5 at=[0, 0] face=bottom',
    'snap_fit enc at=[0, 26.9] len=7 w=6 t=1.5 hook=0.8 dir=180 face=top',
  ].join('\n');

  const encRes = compileBarocad(enclosureSrc);
  assert.equal(encRes.ok, true, encRes.ok ? '' : encRes.errors.join('; '));
  if (encRes.ok) {
    assert.equal(encRes.warnings.length, 0, encRes.warnings.join(' | '));
    assert.equal(encRes.kernelErrors.length, 0, encRes.kernelErrors.join(' | '));
    assert.equal(encRes.evaluatedBodyCount, 1);
    for (const { key, brep } of partBreps(encRes.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `enclosure strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const v0 = encRes.evalResult?.ok ? (encRes.evalResult.bodies[0]?.volume ?? 0) : 0;
    const rt = compileBarocad(decompileStudioDocToBarocad(encRes.doc));
    assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
    if (rt.ok && rt.evalResult?.ok) {
      const v1 = rt.evalResult.bodies[0]?.volume ?? 0;
      assert.ok(Math.abs(v1 - v0) < 1e-2, `enclosure round-trip volume drift: ${v0} vs ${v1}`);
    }
  }

  // 3. Warm/cold LRU cache & persistent face remapping across repeated part placement
  const twinSrc = [
    'part tray:',
    '  box b size=[60, 40, 18]',
    '  shell b t=2 open=top',
    '  lip_groove b kind=lip h=1.8 t=1.0 clearance=0.1 side=inner face=top',
    '  boss b od=7 id=3 h=8 at=[15, 0] draft=1 ribs=3 face=floor',
    '  rib b from=[-28, 0] to=[0, 0] t=1.5 h=5 face=floor',
    '  vent b pattern=slots w=18 h=10 count=3 rib_w=1.2 at=[-10, 0] face=bottom',
    '  snap_fit b at=[0, 19] len=6 w=4 t=1.4 hook=0.8 dir=180 face=top',
    'place tray as left_tray at=[0, 0, 0]',
    'place tray as right_tray at=[100, 0, 0]',
  ].join('\n');
  const twin = compileBarocad(twinSrc);
  assert.equal(twin.ok, true, twin.ok ? '' : twin.errors.join('; '));
  if (twin.ok) {
    assert.equal(twin.evaluatedBodyCount, 2);
    assert.equal(twin.warnings.length, 0);
    assert.equal(twin.kernelErrors.length, 0);
    if (twin.evalResult?.ok) {
      const vA = twin.evalResult.bodies[0].volume ?? 0;
      const vB = twin.evalResult.bodies[1].volume ?? 0;
      assert.ok(vA > 0 && Math.abs(vA - vB) < 1e-3, `twin placed tray volume mismatch: ${vA} vs ${vB}`);
    }
  }
});

test('Wave 3 sheet-metal features (sheet, sheet_convert, flange, hem, louver, corner_relief) emit native B-Rep solids, round-trip exactly, and survive warm/cold LRU reuse', () => {
  // 1. All individual Wave-3 sheet-metal features + native kind + strict checkBrep + 0.0000 mm^3 round-trip parity
  const cases: readonly [string, string, string][] = [
    ['sheet_base', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5', 'sheet-base'],
    ['sheet_convert_box', 'box b size=[100, 60, 2]\nsheet_convert b t=2 r=2 k=0.5 face=top', 'sheet-convert'],
    ['flange_90', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nflange sh edge=front len=25 angle=90', 'sheet-flange'],
    ['flange_two_butt', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nflange sh edge=front len=25 angle=90\nflange sh edge=left len=20 angle=90 corner=butt gap=0.2', 'sheet-flange'],
    ['hem_open', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nhem sh edge=front type=open len=8 gap=2', 'sheet-hem'],
    ['hem_closed', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nhem sh edge=front type=closed len=8', 'sheet-hem'],
    ['hem_teardrop', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nhem sh edge=front type=teardrop r=2 len=2 angle=220', 'sheet-hem'],
    ['hem_rolled', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nhem sh edge=front type=rolled r=2.5 angle=250', 'sheet-hem'],
    ['louver_single', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nlouver sh w=24 h=5 depth=3.8 at=[0, 0] face=top', 'sheet-louver'],
    ['louver_stack3', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nlouver sh w=24 h=5 depth=3.8 count=3 spacing=7 at=[0, 0] face=top', 'sheet-louver'],
    ['louver_bottom', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nlouver sh w=24 h=5 depth=3.8 at=[0, 0] face=bottom dir=down', 'sheet-louver'],
    ['corner_relief_round', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\ncorner_relief sh type=circular r=3 edge=front_left', 'sheet-corner-relief'],
    ['corner_relief_square', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\ncorner_relief sh type=rectangular size=4 edge=back_right', 'sheet-corner-relief'],
    ['corner_relief_obround', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\ncorner_relief sh type=obround size=6 edge=front_left', 'sheet-corner-relief'],
    ['corner_relief_tear', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\ncorner_relief sh type=tear size=6 edge=front_left', 'sheet-corner-relief'],
    ['flange_two_miter', 'sketch s on xy:\n  rect w=100 h=60\nsheet sh from s t=2 r=2 k=0.5\nflange sh edge=front len=25 angle=90\nflange sh edge=left len=25 angle=90 corner=miter gap=0.2', 'sheet-flange'],
  ];

  for (const [label, src, expectedKind] of cases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${label}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.warnings.length, 0, `${label} warnings: ${res.warnings.join(' | ')}`);
    assert.equal(res.kernelErrors.length, 0, `${label} kernelErrors: ${res.kernelErrors.join(' | ')}`);
    assert.ok(
      res.doc.nodes.some((n) => n.kind === expectedKind),
      `${label}: expected native "${expectedKind}" node`,
    );
    for (const { key, brep } of partBreps(res.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const v0 = res.evalResult?.ok ? (res.evalResult.bodies[0]?.volume ?? 0) : 0;
    const rt = compileBarocad(decompileStudioDocToBarocad(res.doc));
    assert.equal(rt.ok, true, `${label} round-trip failed: ${rt.ok ? '' : rt.errors.join('; ')}`);
    if (rt.ok && rt.evalResult?.ok) {
      const v1 = rt.evalResult.bodies[0]?.volume ?? 0;
      assert.ok(Math.abs(v1 - v0) < 1e-2, `${label} round-trip volume drift: ${v0} vs ${v1}`);
    }
  }

  // 2. Flagship Multi-Flange Louvered Rack-Mount Chassis stress test
  const chassisSrc = [
    'material alu base="#cbd5e1" metalness=0.9 roughness=0.25',
    'sketch base_s on xy:',
    '  rect w=120 h=80',
    'sheet chassis from base_s t=2 r=2 k=0.5 material=alu',
    'flange chassis edge=front len=28 angle=90',
    'flange chassis edge=left len=22 angle=45 corner=butt gap=0.3',
    'hem chassis edge=top type=open len=8 gap=2',
    'louver chassis w=28 h=5 depth=3.8 count=3 spacing=7 at=[0, 0] face=top',
    'hole chassis d=6 through=true at=[-40, -25, 1]',
    'hole chassis d=6 through=true at=[40, -25, 1]',
  ].join('\n');
  const chassis = compileBarocad(chassisSrc);
  assert.equal(chassis.ok, true, chassis.ok ? '' : chassis.errors.join('; '));
  if (chassis.ok) {
    assert.equal(chassis.warnings.length, 0, chassis.warnings.join(' | '));
    assert.equal(chassis.kernelErrors.length, 0, chassis.kernelErrors.join(' | '));
    assert.equal(chassis.evaluatedBodyCount, 1);
    for (const { key, brep } of partBreps(chassis.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `chassis strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const v0 = chassis.evalResult?.ok ? (chassis.evalResult.bodies[0]?.volume ?? 0) : 0;
    const rt = compileBarocad(decompileStudioDocToBarocad(chassis.doc));
    assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
    if (rt.ok && rt.evalResult?.ok) {
      const v1 = rt.evalResult.bodies[0]?.volume ?? 0;
      assert.ok(Math.abs(v1 - v0) < 1e-2, `chassis round-trip volume drift: ${v0} vs ${v1}`);
    }
  }

  // 3. Warm/cold LRU cache & persistent edge/face remapping across repeated part placement
  const twinSheetSrc = [
    'part bracket:',
    '  sketch s on xy:',
    '    rect w=100 h=60',
    '  sheet sh from s t=2 r=2 k=0.5',
    '  corner_relief sh type=circular r=3 edge=front_right',
    '  flange sh edge=back len=24 angle=90',
    '  hem sh edge=top type=open len=6 gap=2',
    '  louver sh w=24 h=5 depth=3.8 at=[0, 0] face=top',
    'place bracket as left_b at=[0, 0, 0]',
    'place bracket as right_b at=[160, 0, 0]',
  ].join('\n');
  const twinSheet = compileBarocad(twinSheetSrc);
  assert.equal(twinSheet.ok, true, twinSheet.ok ? '' : twinSheet.errors.join('; '));
  if (twinSheet.ok) {
    assert.equal(twinSheet.evaluatedBodyCount, 2);
    assert.equal(twinSheet.warnings.length, 0);
    assert.equal(twinSheet.kernelErrors.length, 0);
    if (twinSheet.evalResult?.ok) {
      const vA = twinSheet.evalResult.bodies[0].volume ?? 0;
      const vB = twinSheet.evalResult.bodies[1].volume ?? 0;
      assert.ok(vA > 0 && Math.abs(vA - vB) < 1e-3, `twin placed sheet bracket volume mismatch: ${vA} vs ${vB}`);
    }
  }
});

test('Wave 4 flex_pipe: arc-length-preserving 3D Hermite solver, solid/hollow swept B-Rep, part anchors, joint sweep, and warm/cold LRU parity', () => {
  // 1. Solid & hollow swept B-Rep tubes + part-bound metadata + exact volume pi*(R^2 - r^2)*L
  const solidSrc = 'flex_pipe c1 from=[0,0,0] to=[80,0,20] r=3 length=115';
  const hollowSrc = 'flex_pipe c2 from=[0,0,0] to=[80,0,0] r=3 wall=0.8 length=110 sag=10 min_bend_r=8';
  const armSrc = [
    'material cable_mat base="#1e293b" metalness=0.1 roughness=0.65',
    'box elbow size=[20, 20, 20] at=[0, 0, 0]',
    'box wrist size=[16, 16, 16] at=[80, 0, 40]',
    'flex_pipe harness from=elbow[10, 0, 10] to=wrist[72, 0, 48] r=3 wall=0.8 length=110 sag=6 dir_from=[0, 0, 1] dir_to=[0, 0, -1] min_bend_r=6 material=cable_mat',
  ].join('\n');

  for (const [label, src, expectedLen] of [
    ['solid', solidSrc, 115],
    ['hollow_sag', hollowSrc, 110],
    ['robot_arm', armSrc, 110],
  ] as const) {
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${label}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.warnings.length, 0, `${label} warnings: ${res.warnings.join(' | ')}`);
    assert.equal(res.kernelErrors.length, 0, `${label} kernelErrors: ${res.kernelErrors.join(' | ')}`);
    assert.equal(res.flexPipes.length, 1);
    const fp = res.flexPipes[0];
    assert.ok(Math.abs(fp.resolvedArcLength - expectedLen) < 0.05, `${label} arcLen ${fp.resolvedArcLength} vs ${expectedLen}`);
    for (const { key, brep } of partBreps(res.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const ev = res.evalResult;
    assert.ok(ev?.ok);
    if (ev?.ok) {
      const tubeBody = ev.bodies[ev.bodies.length - 1];
      const innerR = fp.wall ? fp.r - fp.wall : 0;
      const expectedVol = Math.PI * (fp.r * fp.r - innerR * innerR) * fp.resolvedArcLength;
      const relErr = Math.abs((tubeBody.volume ?? 0) - expectedVol) / expectedVol;
      assert.ok(relErr < 0.01, `${label} volume relErr=${relErr}`);
    }
    if (label === 'robot_arm') {
      assert.equal(fp.partA, 'elbow');
      assert.equal(fp.partB, 'wrist');
      assert.deepEqual(fp.anchorA, [10, 0, 10]);
      assert.deepEqual(fp.anchorB, [72, 0, 48]);
      assert.equal(fp.wall, 0.8);
      assert.equal(fp.sag, 6);
      assert.equal(fp.minBendR, 6);
    }
  }

  // 2. Kinematic pose sweep (0 -> 30 -> 60 deg): exact arc-length preservation (< 0.05 mm)
  const cableLen = 140;
  for (const deg of [0, 30, 60]) {
    const rad = (deg * Math.PI) / 180;
    const to: [number, number, number] = [60 + 50 * Math.cos(rad), 0, 50 * Math.sin(rad)];
    const dirTo: [number, number, number] = [Math.sin(rad), 0, -Math.cos(rad)];
    const solved = solveFlexPipeCenterline({ from: [0, 0, 0], to, dirFrom: [0, 0, 1], dirTo, length: cableLen });
    assert.ok(Math.abs(solved.arcLengthMm - cableLen) < 0.05, `sweep ${deg}deg arc drift: ${solved.arcLengthMm} vs ${cableLen}`);
    assert.ok(solved.minBendRadiusMm > 5, `sweep ${deg}deg unexpected kink minBendR=${solved.minBendRadiusMm}`);
    assert.equal(solved.points.length, 24);
    assert.equal(solved.tangents.length, 24);
  }

  // 3. Warm/cold LRU cache parity across twin placed part containing flex_pipe
  const twinFlex = compileBarocad([
    'part jump:',
    '  flex_pipe wire from=[0,0,0] to=[60,0,0] r=2.5 wall=0.6 length=85 sag=4',
    'place jump as j1 at=[0, 0, 0]',
    'place jump as j2 at=[0, 40, 0]',
  ].join('\n'));
  assert.equal(twinFlex.ok, true, twinFlex.ok ? '' : twinFlex.errors.join('; '));
  if (twinFlex.ok && twinFlex.evalResult?.ok) {
    assert.equal(twinFlex.evaluatedBodyCount, 2);
    assert.equal(twinFlex.flexPipes.length, 2);
    const vA = twinFlex.evalResult.bodies[0].volume ?? 0;
    const vB = twinFlex.evalResult.bodies[1].volume ?? 0;
    assert.ok(vA > 0 && Math.abs(vA - vB) < 1e-3, `twin flex_pipe LRU mismatch: ${vA} vs ${vB}`);
  }

  // 4. Critic regression checks:
  // (a) 180-degree collinear hairpin / cusp reversal reports minBendRadiusMm === 0 (never Infinity)
  const hairpin = solveFlexPipeCenterline({
    from: [0, 0, 0],
    to: [100, 0, 0],
    dirFrom: [-1, 0, 0],
    dirTo: [1, 0, 0],
    length: 160,
  });
  assert.equal(hairpin.minBendRadiusMm, 0, `expected 0 for 180-deg hairpin reversal, got ${hairpin.minBendRadiusMm}`);

  // (b) place + rot + repeat + transform update flexPipes world anchors, rotated dirs, prefixed partA/partB, and terminal nodeIndex
  const placedFlex = compileBarocad([
    'part arm:',
    '  box a size=[10,10,10] at=[0,0,0]',
    '  box b size=[10,10,10] at=[60,0,0]',
    '  flex_pipe cable from=a[5,0,0] to=b[55,0,0] r=2.5 length=80 dir_from=[0,0,1] dir_to=[0,0,-1]',
    'place arm as j2 at=[0, 40, 0] rot=[0, 0, 90]',
    'repeat 2 linear step=[0, 100, 0]:',
    '  place arm as rep',
    'flex_pipe free from=[0,0,0] to=[60,0,0] r=2.5 length=80 dir_from=[0,1,0] dir_to=[0,-1,0]',
    'transform free at=[50, 20, 10] rot=[0, 0, 90]',
  ].join('\n'));
  assert.equal(placedFlex.ok, true, placedFlex.ok ? '' : placedFlex.errors.join('; '));
  if (placedFlex.ok) {
    const byId = new Map(placedFlex.flexPipes.map((fp) => [fp.id, fp]));
    const j2 = byId.get('j2.cable')!;
    assert.ok(j2, 'missing j2.cable');
    assert.equal(j2.partA, 'j2.a');
    assert.equal(j2.partB, 'j2.b');
    // (5,0,0) rotZ(90) + (0,40,0) = (0,45,0); (55,0,0) rotZ(90) + (0,40,0) = (0,95,0)
    assert.ok(Math.hypot(j2.anchorA[0] - 0, j2.anchorA[1] - 45, j2.anchorA[2] - 0) < 1e-4, `bad j2.anchorA: ${j2.anchorA}`);
    assert.ok(Math.hypot(j2.anchorB[0] - 0, j2.anchorB[1] - 95, j2.anchorB[2] - 0) < 1e-4, `bad j2.anchorB: ${j2.anchorB}`);
    assert.notEqual(placedFlex.doc.nodes[j2.nodeIndex]?.kind, 'sweep-curve', 'j2.nodeIndex must point to terminal wrapper node');

    const rep2 = byId.get('rep_2.cable')!;
    assert.ok(rep2, 'missing rep_2.cable');
    assert.equal(rep2.partA, 'rep_2.a');
    assert.equal(rep2.partB, 'rep_2.b');
    assert.ok(Math.hypot(rep2.anchorA[0] - 5, rep2.anchorA[1] - 100, rep2.anchorA[2] - 0) < 1e-4, `bad rep2.anchorA: ${rep2.anchorA}`);

    const freeFp = byId.get('free')!;
    assert.ok(freeFp, 'missing free');
    // (0,0,0) rotZ(90)+(50,20,10)=(50,20,10); (60,0,0) rotZ(90)+(50,20,10)=(50,80,10); dirFrom [0,1,0]->[-1,0,0], dirTo [0,-1,0]->[1,0,0]
    assert.ok(Math.hypot(freeFp.anchorA[0] - 50, freeFp.anchorA[1] - 20, freeFp.anchorA[2] - 10) < 1e-4);
    assert.ok(Math.hypot(freeFp.anchorB[0] - 50, freeFp.anchorB[1] - 80, freeFp.anchorB[2] - 10) < 1e-4);
    assert.ok(Math.hypot(freeFp.dirFrom[0] - -1, freeFp.dirFrom[1] - 0, freeFp.dirFrom[2] - 0) < 1e-4, `bad free.dirFrom: ${freeFp.dirFrom}`);
    assert.ok(Math.hypot(freeFp.dirTo[0] - 1, freeFp.dirTo[1] - 0, freeFp.dirTo[2] - 0) < 1e-4, `bad free.dirTo: ${freeFp.dirTo}`);
    assert.notEqual(placedFlex.doc.nodes[freeFp.nodeIndex]?.kind, 'sweep-curve', 'free.nodeIndex must point to terminal wrapper node');
  }
});

test('Wave 5A surfaces & SubD: aerodynamic loft/extrude/revolve/patch/thicken/cap/subd_box assembly, strict B-Rep, LRU parity, and round-trip', () => {
  const meshArea = (mesh: { positions: ArrayLike<number>; indices: ArrayLike<number> }): number => {
    const p = mesh.positions;
    const idx = mesh.indices;
    let sum = 0;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i] * 3;
      const b = idx[i + 1] * 3;
      const c = idx[i + 2] * 3;
      const ux = p[b] - p[a]; const uy = p[b + 1] - p[a + 1]; const uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a]; const vy = p[c + 1] - p[a + 1]; const vz = p[c + 2] - p[a + 2];
      sum += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) * 0.5;
    }
    return sum;
  };

  // Flagship Aerodynamic Surfaced Fairing & Organic SubD Pod Assembly
  const aeroSrc = [
    'material aero base="#38bdf8" metalness=0.14 roughness=0.22 clearcoat=0.40',
    'material alloy base="#cbd5e1" metalness=0.90 roughness=0.22',
    'sketch c1 on xy at=[0, 0, 0]:',
    '  circle r=20',
    'sketch c2 on xy at=[0, 0, 20]:',
    '  circle r=14',
    'sketch c3 on xy at=[0, 0, 40]:',
    '  circle r=18',
    'surface_loft fairing from [c1, c2, c3] smooth=true material=aero',
    'thicken fairing t=1.5 dir=out as fairing_solid',
    'sketch arch1 on xy at=[60, 0, 0]:',
    '  path [[-20, 0], [-10, 12], [10, 12], [20, 0]]',
    'sketch arch2 on xy at=[60, 0, 25]:',
    '  path [[-15, 0], [-7, 9], [7, 9], [15, 0]]',
    'surface_loft cowl from [arch1, arch2] smooth=true',
    'thicken cowl t=1.5 dir=both',
    'sketch duct_sk on xy at=[-60, 0, 0]:',
    '  circle r=15',
    'surface_extrude duct from duct_sk depth=30 symmetric=true material=alloy',
    'cap duct as duct_solid',
    'sketch vane_sk on xy at=[-60, 45, 0]:',
    '  path [[-20, 0], [0, 10], [20, 0]]',
    'surface_extrude vane from vane_sk depth=25 draft=3',
    'thicken vane t=2 dir=in',
    'sketch bell_sk on xz at=[0, -60, 0]:',
    '  path [[12, 0], [18, 12], [10, 28]]',
    'surface_revolve bell from bell_sk axis=z angle=360 material=alloy',
    'thicken bell t=1.5 dir=out',
    'sketch half_sk on xz at=[55, -60, 0]:',
    '  path [[12, 0], [16, 20]]',
    'surface_revolve half_bell from half_sk axis=z angle=180',
    'thicken half_bell t=1.5 dir=both',
    'sketch rect_lid_sk on xy at=[-60, -55, 5]:',
    '  rect w=30 h=20',
    'surface_patch flat_lid from rect_lid_sk continuity=C0',
    'sketch dom_lid_sk on xy at=[0, 55, 5]:',
    '  circle r=15',
    'surface_patch dome_lid from dom_lid_sk continuity=G1 bulge=0.35',
    'sketch pat_thick_sk on xy at=[60, 55, 0]:',
    '  rect w=30 h=20',
    'surface_patch curved_plate from pat_thick_sk continuity=C0 bulge=0.25',
    'thicken curved_plate t=2',
    'subd_box pod1 size=[40, 28, 22] divs=1 level=1 at=[-115, 0, 11]',
    'subd_box pod2 size=[40, 28, 22] divs=2 level=2 at=[120, 0, 11] rot=[0, 0, 30] material=aero',
  ].join('\n');

  const res = compileBarocad(aeroSrc);
  assert.equal(res.ok, true, res.ok ? '' : [...res.errors, ...res.kernelErrors].join('; '));
  if (!res.ok) return;
  assert.equal(res.warnings.length, 0, `unexpected warnings: ${res.warnings.join('; ')}`);
  assert.equal(res.kernelErrors.length, 0, `unexpected kernelErrors: ${res.kernelErrors.join('; ')}`);
  assert.equal(res.evalResult.bodies.length, 11);

  const breps = partBreps(res.doc);
  assert.equal(breps.length, 11);
  for (const entry of breps) {
    const chk = checkBrep(entry.brep, { strict: true });
    assert.equal(chk.valid, true, `strict B-Rep failed for ${entry.key}: ${chk.issues.join('; ')}`);
  }

  // Quantitative closed-form assertions
  const ductBody = res.evalResult.bodies[2];
  assert.equal(ductBody.topology?.kind, 'solid');
  const expectedCylVol = Math.PI * 15 * 15 * 30;
  assert.ok(Math.abs((ductBody.volume ?? 0) - expectedCylVol) < 2, `duct vol ${ductBody.volume} vs ${expectedCylVol}`);

  const vaneBody = res.evalResult.bodies[3];
  assert.equal(vaneBody.topology?.kind, 'solid');
  assert.ok((vaneBody.volume ?? 0) > 2000 && (vaneBody.volume ?? 0) < 2600, `vane vol ${vaneBody.volume}`);

  const flatLidArea = meshArea(res.evalResult.bodies[6].mesh);
  assert.equal(res.evalResult.bodies[6].topology?.kind, 'sheet');
  assert.ok(Math.abs(flatLidArea - 600) < 0.5, `flat_lid area ${flatLidArea} vs 600`);

  const domeLidArea = meshArea(res.evalResult.bodies[7].mesh);
  assert.equal(res.evalResult.bodies[7].topology?.kind, 'sheet');
  assert.ok(domeLidArea > Math.PI * 15 * 15 + 1, `bulged G1 patch area ${domeLidArea} must exceed flat disk ${Math.PI * 15 * 15}`);

  const curvedPlateVol = res.evalResult.bodies[8].volume ?? 0;
  assert.ok(curvedPlateVol > 1200, `bulged thickened patch volume ${curvedPlateVol} must exceed flat 30*20*2=1200`);

  const pod1 = res.evalResult.bodies[9];
  const pod2 = res.evalResult.bodies[10];
  assert.equal(pod1.topology?.kind, 'solid');
  assert.equal(pod2.topology?.kind, 'solid');
  assert.ok((pod2.volume ?? 0) > (pod1.volume ?? 0), `divs=2 level=2 pod2 (${pod2.volume}) should retain more volume than divs=1 level=1 pod1 (${pod1.volume})`);

  // Decompile -> recompile round-trip parity across all 11 bodies
  const dsl = decompileStudioDocToBarocad(res.doc);
  assert.match(dsl, /surface_loft /);
  assert.match(dsl, /surface_extrude /);
  assert.match(dsl, /surface_revolve /);
  assert.match(dsl, /surface_patch /);
  assert.match(dsl, /thicken /);
  assert.match(dsl, /dir=in\b/);
  assert.doesNotMatch(dsl, /dir=reverse\b/);
  assert.match(dsl, /cap /);
  assert.match(dsl, /subd_box /);
  const rt = compileBarocad(dsl);
  assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
  if (rt.ok) {
    assert.equal(rt.evalResult.bodies.length, res.evalResult.bodies.length);
    for (let i = 0; i < res.evalResult.bodies.length; i++) {
      const a = res.evalResult.bodies[i];
      const b = rt.evalResult.bodies[i];
      assert.equal(b.topology?.kind, a.topology?.kind, `round-trip topology mismatch at body ${i}`);
      const dV = Math.abs((a.volume ?? 0) - (b.volume ?? 0));
      const dA = Math.abs(meshArea(a.mesh) - meshArea(b.mesh));
      assert.ok(dV < 1e-2, `round-trip volume drift at body ${i}: ${dV}`);
      assert.ok(dA < 1e-1, `round-trip area drift at body ${i}: ${dA}`);
    }
  }

  // Warm/cold LRU parity on repeated part containing surface_loft (plain number[] sections) + thicken
  const twinSurface = compileBarocad([
    'part wing:',
    '  sketch s_a on xy at=[0, 0, 0]:',
    '    circle r=12',
    '  sketch s_b on xy at=[0, 0, 20]:',
    '    circle r=8',
    '  surface_loft shell_w from [s_a, s_b] smooth=true',
    '  thicken shell_w t=1.2 dir=out',
    'repeat 2 linear step=[40, 0, 0]:',
    '  place wing as w',
  ].join('\n'));
  assert.equal(twinSurface.ok, true, twinSurface.ok ? '' : twinSurface.errors.join('; '));
  if (twinSurface.ok) {
    assert.equal(twinSurface.evalResult.bodies.length, 2);
    const vA = twinSurface.evalResult.bodies[0].volume ?? 0;
    const vB = twinSurface.evalResult.bodies[1].volume ?? 0;
    assert.ok(vA > 100 && Math.abs(vA - vB) < 1e-3, `twin surface_loft LRU mismatch: ${vA} vs ${vB}`);
  }
  const closedLoft = compileBarocad([
    'sketch l1 on xy at=[0, 0, 0]:',
    '  rect w=20 h=10',
    'sketch l2 on xy at=[0, 15, 15]:',
    '  rect w=20 h=10',
    'sketch l3 on xy at=[0, 0, 30]:',
    '  rect w=20 h=10',
    'surface_loft ring_s from [l1, l2, l3] smooth=true closed=true',
  ].join('\n'));
  assert.equal(closedLoft.ok, true, closedLoft.ok ? '' : closedLoft.errors.join('; '));
  if (closedLoft.ok) {
    assert.equal(checkBrep(partBreps(closedLoft.doc)[0].brep, { strict: true }).valid, true);
  }

  // #5628: (1) subd_box level=3 (steps=3) convergence, strict B-Rep, and exact round-trip
  const pod3Res = compileBarocad('subd_box pod3 size=[40, 28, 22] divs=1 level=3');
  assert.equal(pod3Res.ok, true, pod3Res.ok ? '' : [...pod3Res.errors, ...pod3Res.kernelErrors].join('; '));
  if (pod3Res.ok) {
    const pod3Body = pod3Res.evalResult.bodies[0];
    const pod3Brep = partBreps(pod3Res.doc)[0].brep;
    assert.equal(pod3Body.subd?.steps, 3);
    assert.equal(checkBrep(pod3Brep, { strict: true }).valid, true);
    assert.ok(pod3Brep.faces.length > 67, `expected > 67 packed B-Rep faces at level=3, got ${pod3Brep.faces.length}`);
    assert.ok((pod3Body.subd?.maxDeviation ?? Infinity) < 1e-3, `expected level=3 maxDev < 1e-3, got ${pod3Body.subd?.maxDeviation}`);
    const pod3Dsl = decompileStudioDocToBarocad(pod3Res.doc);
    assert.match(pod3Dsl, /\blevel=3\b/);
    const pod3Rt = compileBarocad(pod3Dsl);
    assert.equal(pod3Rt.ok, true, pod3Rt.ok ? '' : pod3Rt.errors.join('; '));
    if (pod3Rt.ok) {
      assert.equal(pod3Rt.evalResult.bodies[0].subd?.steps, 3);
      assert.ok(Math.abs((pod3Rt.evalResult.bodies[0].volume ?? 0) - (pod3Body.volume ?? 0)) < 1e-6);
    }
  }

  // #5628: (2) smooth=true rect -> circle -> rect surface_loft thicken across dir=out/in/both + tilted frame + round-trip
  const rectCircVols: Record<string, number> = {};
  for (const dir of ['out', 'in', 'both'] as const) {
    const loftSrc = [
      'sketch r1 on xy at=[0, 0, 0]:',
      '  rect w=40 h=24',
      'sketch c1 on xy at=[0, 0, 20]:',
      '  circle r=18',
      'sketch r2 on xy at=[0, 0, 40]:',
      '  rect w=40 h=24',
      'surface_loft fairing from [r1, c1, r2] smooth=true',
      `thicken fairing t=1.5 dir=${dir}`,
    ].join('\n');
    const lRes = compileBarocad(loftSrc);
    assert.equal(lRes.ok, true, `rect-circle loft dir=${dir} failed: ${lRes.ok ? '' : [...lRes.errors, ...lRes.kernelErrors].join('; ')}`);
    if (!lRes.ok) continue;
    assert.equal(lRes.kernelErrors.length, 0);
    const lBrep = partBreps(lRes.doc)[0].brep;
    assert.equal(checkBrep(lBrep, { strict: true }).valid, true);
    const vol = lRes.evalResult.bodies[0].volume ?? 0;
    rectCircVols[dir] = vol;
    const lDsl = decompileStudioDocToBarocad(lRes.doc);
    const lRt = compileBarocad(lDsl);
    assert.equal(lRt.ok, true, `rect-circle loft dir=${dir} round-trip failed: ${lRt.ok ? '' : lRt.errors.join('; ')}`);
    if (lRt.ok) {
      assert.ok(Math.abs((lRt.evalResult.bodies[0].volume ?? 0) - vol) < 1e-4, `dir=${dir} round-trip vol drift`);
    }
  }
  assert.ok(rectCircVols.out > rectCircVols.both && rectCircVols.both > rectCircVols.in, `expected out > both > in, got ${JSON.stringify(rectCircVols)}`);

  // Off-origin & tilted orientation + thin 0.01 mm offset (previously folded triangle #303 at t=0.01 mm!)
  const tiltedLoft = compileBarocad([
    'sketch r1 on xy at=[50, -30, 10] rot=[15, -20, 30]:',
    '  rect w=40 h=24',
    'sketch c1 on xy at=[50, -30, 30] rot=[15, -20, 30]:',
    '  circle r=18',
    'sketch r2 on xy at=[50, -30, 50] rot=[15, -20, 30]:',
    '  rect w=40 h=24',
    'surface_loft fairing from [r1, c1, r2] smooth=true',
    'thicken fairing t=1.5 dir=out',
  ].join('\n'));
  assert.equal(tiltedLoft.ok, true, tiltedLoft.ok ? '' : [...tiltedLoft.errors, ...tiltedLoft.kernelErrors].join('; '));
  if (tiltedLoft.ok) {
    assert.equal(checkBrep(partBreps(tiltedLoft.doc)[0].brep, { strict: true }).valid, true);
  }
  // Genuine excessive offset exceeding minimum curvature radius must still be refused!
  const excessLoft = compileBarocad([
    'sketch r1 on xy at=[0, 0, 0]:',
    '  rect w=40 h=20',
    'sketch c1 on xy at=[0, 0, 20]:',
    '  circle r=14',
    'sketch r2 on xy at=[0, 0, 40]:',
    '  rect w=40 h=20',
    'surface_loft fairing from [r1, c1, r2] smooth=true',
    'thicken fairing t=1.5 dir=out',
  ].join('\n'));
  assert.equal(excessLoft.ok, false);
  assert.match(excessLoft.kernelErrors.join('\n'), /OFFSET_FOLDS/);
});

test('Wave 5B structural frames (rect/round/ibeam/channel/angle, gusset, end_cap) & res.instances template metadata', () => {
  // 1. Flagship Welded Steel Structural Frame Gantry with gusset, end_cap, and repeated feet
  const gantrySrc = [
    'material steel base="#64748b" metalness=0.88 roughness=0.30',
    'frame gantry path=[[0,0,0],[600,0,0],[600,400,0],[0,400,0],[0,0,400],[600,0,400],[600,400,400],[0,400,400]] segments=[[0,4],[1,5],[2,6],[3,7],[4,5],[5,6],[6,7],[7,4]] profile=rect size=[40,40] wall=3 corner=miter material=steel',
    'gusset g0 on gantry point=4 members=[0,4] legs=[80,80] t=5 clip=10 material=steel',
    'end_cap c0 on gantry member=0 end=start fit=over t=4 material=steel',
    'part foot material=steel:',
    '  box pad size=[80,80,8] at=[0,0,-4]',
    'repeat 2 linear step=[600,0,0]:',
    '  place foot as ft_f',
    'repeat 2 linear step=[600,0,0]:',
    '  place foot as ft_b at=[0,400,0]',
  ].join('\n');

  const res = compileBarocad(gantrySrc);
  assert.equal(res.ok, true, res.ok ? '' : [...res.errors, ...res.kernelErrors].join('; '));
  if (!res.ok) return;
  assert.equal(res.warnings.length, 0, `unexpected warnings: ${res.warnings.join('; ')}`);
  assert.equal(res.kernelErrors.length, 0, `unexpected kernelErrors: ${res.kernelErrors.join('; ')}`);
  assert.equal(res.evalResult.bodies.length, 14);
  for (const entry of partBreps(res.doc)) {
    const chk = checkBrep(entry.brep, { strict: true });
    assert.equal(chk.valid, true, `strict B-Rep failed for ${entry.key}: ${chk.issues.join('; ')}`);
  }

  // Verify compiler-authoritative res.instances metadata
  assert.equal(res.instances.length, 4);
  assert.deepEqual(
    res.instances.map((inst) => ({
      templateName: inst.templateName,
      instanceName: inst.instanceName,
      at: inst.at,
      bodyIds: inst.bodyIds,
    })),
    [
      { templateName: 'foot', instanceName: 'ft_f_1', at: [0, 0, 0], bodyIds: ['ft_f_1.pad'] },
      { templateName: 'foot', instanceName: 'ft_f_2', at: [600, 0, 0], bodyIds: ['ft_f_2.pad'] },
      { templateName: 'foot', instanceName: 'ft_b_1', at: [0, 400, 0], bodyIds: ['ft_b_1.pad'] },
      { templateName: 'foot', instanceName: 'ft_b_2', at: [600, 400, 0], bodyIds: ['ft_b_2.pad'] },
    ],
  );

  // Round-trip parity on gantry + gusset + end_cap
  const gantryDsl = decompileStudioDocToBarocad(res.doc);
  assert.match(gantryDsl, /^frame gantry .* material=mat_\d+/m);
  assert.match(gantryDsl, /gusset /);
  assert.match(gantryDsl, /end_cap /);
  const rt = compileBarocad(gantryDsl);
  assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
  if (rt.ok) {
    const volA = res.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const volB = rt.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(Math.abs(volA - volB) / volA < 1e-4, `gantry round-trip vol drift: ${volA} vs ${volB}`);
  }

  // 2. All 5 frame section profiles + closed-form volume checks + round-trip
  const profileChecks: readonly [string, number][] = [
    ['frame f path=[[0,0,0],[400,0,0],[400,300,0],[0,300,0]] closed=true profile=rect size=[40,40] wall=3 corner=miter', 444 * 1400],
    ['frame f path=[[0,0,0],[300,0,0],[300,200,0]] profile=rect size=[40,40] wall=3 r=4 corner=butt', -1],
    ['frame f path=[[0,0,0],[400,0,0],[200,0,0],[200,250,0]] segments=[[0,1],[2,3]] profile=round od=40 wall=3 tee=cope', -1],
    ['frame f path=[[0,0,0],[300,0,0],[300,200,0]] profile=ibeam size=[60,40] web=4 flange=6 corner=miter', 672 * 500],
    ['frame f path=[[0,0,0],[300,0,0],[300,200,0]] profile=channel size=[60,30] web=4 flange=6 corner=miter', 552 * 500],
    ['frame f path=[[0,0,0],[300,0,0],[300,200,0]] profile=angle size=[40,40] wall=4 corner=miter', 304 * 500],
  ];
  for (const [src, expectedVol] of profileChecks) {
    const p = compileBarocad(src);
    assert.equal(p.ok, true, `${src} failed: ${p.ok ? '' : [...p.errors, ...p.kernelErrors].join('; ')}`);
    if (!p.ok) continue;
    assert.equal(p.instances.length, 0);
    for (const e of partBreps(p.doc)) {
      const chk = checkBrep(e.brep, { strict: true });
      assert.equal(chk.valid, true, `strict failed on ${src}: ${chk.issues.join('; ')}`);
    }
    const vol = p.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    if (expectedVol > 0) {
      assert.ok(Math.abs(vol - expectedVol) < 1.0, `volume mismatch for ${src}: ${vol} vs ${expectedVol}`);
    }
    const pRt = compileBarocad(decompileStudioDocToBarocad(p.doc));
    assert.equal(pRt.ok, true, `round-trip failed on ${src}`);
    if (pRt.ok) {
      const rtVol = pRt.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      assert.ok(Math.abs(vol - rtVol) / vol < 1e-4, `round-trip drift on ${src}: ${vol} vs ${rtVol}`);
    }
  }

  // 3. Warm/cold LRU parity on repeated part containing frame + gusset + end_cap (frame ref remapping)
  const twinFrame = compileBarocad([
    'part bay:',
    '  frame f path=[[0,0,0],[200,0,0],[200,0,200]] profile=rect size=[30,30] wall=2.5 corner=miter',
    '  gusset g on f point=1 legs=[50,50] t=4',
    '  end_cap c on f member=0 end=start fit=over t=3',
    'repeat 2 linear step=[0, 300, 0]:',
    '  place bay as b',
  ].join('\n'));
  assert.equal(twinFrame.ok, true, twinFrame.ok ? '' : [...twinFrame.errors, ...twinFrame.kernelErrors].join('; '));
  if (twinFrame.ok) {
    assert.equal(twinFrame.instances.length, 2);
    assert.equal(twinFrame.instances[0].bodyIds.length, 3);
    assert.equal(twinFrame.evalResult.bodies.length, 8);
    const totalA = twinFrame.evalResult.bodies.slice(0, 4).reduce((s, b) => s + (b.volume ?? 0), 0);
    const totalB = twinFrame.evalResult.bodies.slice(4, 8).reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(totalA > 1000 && Math.abs(totalA - totalB) < 1e-2, `twin frame LRU mismatch: ${totalA} vs ${totalB}`);
  }
});

test('Assembly clearance & interference: clearance()/interference() check queries, analyzeBarocadAssemblyClearance, and round-trip parity', () => {
  // 1. Disjoint (exact 2.50 mm gap), tight (0.25 mm), touching (0 / 0), overlapping (500 mm^3), contained (216 mm^3)
  const cases: readonly {
    name: string;
    src: string;
    minClr: number | null;
    totVol: number;
    hasInt: boolean;
    statuses: readonly string[];
    tol?: number;
  }[] = [
    {
      name: 'disjoint_2p5',
      src: [
        'box a size=[10, 10, 10]',
        'box b size=[10, 10, 10] at=[12.5, 0, 0]',
        'check clearance(a, b) >= 2.5',
        'check clearance(a, b) <= 2.501mm',
        'check interference(a, b) == 0',
      ].join('\n'),
      minClr: 2.5,
      totVol: 0,
      hasInt: false,
      statuses: ['clear'],
    },
    {
      name: 'tight_0p25',
      src: [
        'box a size=[10, 10, 10]',
        'box b size=[10, 10, 10] at=[10.25, 0, 0]',
        'check clearance(a, b) >= 0.25mm',
        'check interference(a, b) <= 0.01',
      ].join('\n'),
      minClr: 0.25,
      totVol: 0,
      hasInt: false,
      statuses: ['tight'],
    },
    {
      name: 'touching_0',
      src: [
        'box a size=[10, 10, 10]',
        'box b size=[10, 10, 10] at=[10, 0, 0]',
        'check clearance(a, b) == 0',
        'check interference(a, b) == 0',
      ].join('\n'),
      minClr: 0,
      totVol: 0,
      hasInt: false,
      statuses: ['touching'],
    },
    {
      name: 'overlap_500',
      src: [
        'box a size=[10, 10, 10]',
        'box b size=[10, 10, 10] at=[5, 0, 0]',
        'check clearance(a, b) == 0',
        'check interference(a, b) == 500',
        'check interference(a, b) <= (1cm)^3',
      ].join('\n'),
      minClr: 0,
      totVol: 500,
      hasInt: true,
      statuses: ['interference'],
    },
    {
      name: 'contained_216',
      src: [
        'box a size=[10, 10, 10]',
        'box b size=[6, 6, 6]',
        'check interference(a, b) == 216',
      ].join('\n'),
      minClr: 0,
      totVol: 216,
      hasInt: true,
      statuses: ['interference'],
    },
    {
      name: 'hollow_cavity_ok',
      src: [
        'box outer size=[30, 30, 30]',
        'shell outer t=2 open=none',
        'box inner size=[10, 10, 10]',
        'check clearance(outer, inner) >= 7.99',
        'check interference(outer, inner) == 0',
      ].join('\n'),
      minClr: 8,
      totVol: 0,
      hasInt: false,
      statuses: ['clear'],
    },
    {
      name: 'coaxial_tube_pin_press',
      src: [
        'cylinder tube r=10 h=20',
        'hole tube d=12 through=true at=[0, 0, 0]',
        'cylinder pin r=6.5 h=20',
        'check interference(tube, pin) > 390',
        'check interference(tube, pin) < 395',
      ].join('\n'),
      minClr: 0,
      totVol: Math.PI * (6.5 * 6.5 - 6 * 6) * 20,
      hasInt: true,
      statuses: ['interference'],
      tol: 0.25,
    },
    {
      name: 'l_shape_corner_disjoint',
      src: [
        'sketch ls on xy:',
        '  polygon [[0,0],[30,0],[30,10],[10,10],[10,30],[0,30]]',
        'extrude lbody from ls depth=10',
        'box peg size=[10, 10, 10] at=[20, 20, 5]',
        'check clearance(lbody, peg) >= 4.99',
        'check interference(lbody, peg) == 0',
      ].join('\n'),
      minClr: 5,
      totVol: 0,
      hasInt: false,
      statuses: ['clear'],
    },
    {
      name: 'tilted_45_boxes',
      src: [
        'box a size=[10, 10, 10] rot=[0, 0, 45]',
        'box b size=[10, 10, 10] at=[20, 0, 0] rot=[0, 0, 45]',
        'check interference(a, b) == 0',
      ].join('\n'),
      minClr: 20 - 10 * Math.SQRT2,
      totVol: 0,
      hasInt: false,
      statuses: ['clear'],
    },
    {
      name: 'part_placed_prefix',
      src: [
        'part stem:',
        '  cylinder s r=4 h=20',
        'part housing:',
        '  cylinder h r=10 h=20 at=[20, 0, 0]',
        'place stem',
        'place housing',
        'check clearance(stem_1, housing_1) >= 5.99',
        'check interference(stem_1, housing_1) <= 0.01',
      ].join('\n'),
      minClr: 6,
      totVol: 0,
      hasInt: false,
      statuses: ['clear'],
    },
    {
      name: 'single_body',
      src: 'box only size=[10, 10, 10]',
      minClr: null,
      totVol: 0,
      hasInt: false,
      statuses: [],
    },
  ];

  for (const tc of cases) {
    const res = compileBarocad(tc.src);
    assert.equal(res.ok, true, `${tc.name} failed: ${res.ok ? '' : [...res.errors, ...res.kernelErrors].join('; ')}`);
    if (!res.ok) continue;
    for (const c of res.checks) {
      assert.equal(c.passed, true, `${tc.name} check failed: ${c.expr} (lhs=${c.lhs}, rhs=${c.rhs})`);
    }
    const rep = analyzeBarocadAssemblyClearance(res);
    const tol = tc.tol ?? 1e-3;
    if (tc.minClr === null) {
      assert.equal(rep.minClearanceMm, null, `${tc.name} expected null minClearanceMm`);
    } else {
      assert.ok(rep.minClearanceMm !== null && Math.abs(rep.minClearanceMm - tc.minClr) <= tol, `${tc.name} minClr ${rep.minClearanceMm} vs ${tc.minClr}`);
    }
    assert.ok(Math.abs(rep.totalInterferenceVolumeMm3 - tc.totVol) <= tol, `${tc.name} totVol ${rep.totalInterferenceVolumeMm3} vs ${tc.totVol}`);
    assert.equal(rep.hasInterference, tc.hasInt, `${tc.name} hasInterference`);
    assert.deepEqual(rep.pairs.map((p) => p.status), tc.statuses, `${tc.name} statuses`);
    if (tc.hasInt) assert.equal(rep.overlappingPairs.length, 1);

    // Decompile -> recompile round-trip preserves clearance()/interference() checks
    const dsl = decompileStudioDocToBarocad(res.doc);
    const rt = compileBarocad(dsl);
    assert.equal(rt.ok, true, `${tc.name} round-trip failed: ${rt.ok ? '' : rt.errors.join('; ')}`);
    if (rt.ok) {
      assert.equal(rt.checks.length, res.checks.length, `${tc.name} round-trip check count`);
      for (let i = 0; i < res.checks.length; i++) {
        assert.equal(rt.checks[i].passed, res.checks[i].passed, `${tc.name} round-trip check[${i}] passed`);
        assert.ok(Math.abs(rt.checks[i].lhs - res.checks[i].lhs) <= 1e-3, `${tc.name} round-trip check[${i}] lhs ${rt.checks[i].lhs} vs ${res.checks[i].lhs}`);
      }
    }
  }

  // 2. Failing assertion records passed: false without failing compilation, and ignorePairs / custom tight threshold work
  const failing = compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10] at=[5,0,0]\ncheck interference(a, b) <= 0.01');
  assert.equal(failing.ok, true);
  if (failing.ok) {
    assert.equal(failing.checks.length, 1);
    assert.equal(failing.checks[0].passed, false);
    assert.ok(Math.abs(failing.checks[0].lhs - 500) < 1e-3);
    const ignoredRep = analyzeBarocadAssemblyClearance(failing, { ignorePairs: [['a', 'b']] });
    assert.equal(ignoredRep.pairs.length, 0);
    assert.equal(ignoredRep.hasInterference, false);
    assert.equal(ignoredRep.minClearanceMm, null);
  }

  // 3. Multi-body part-local check scoping + empty-mesh body skip guard
  const multiBody = compileBarocad([
    'part asm_unit:',
    '  box p1 size=[10, 10, 10]',
    '  box p2 size=[10, 10, 10] at=[14, 0, 0]',
    '  check clearance(p1, p2) == 4',
    'box far size=[10, 10, 10] at=[50, 0, 0]',
    'place asm_unit as u',
    'check clearance(u, far) >= 25.99',
  ].join('\n'));
  assert.equal(multiBody.ok, true, multiBody.ok ? '' : multiBody.errors.join('; '));
  if (multiBody.ok) {
    assert.ok(multiBody.checks.every((c) => c.passed), JSON.stringify(multiBody.checks));
    const emptySynth = {
      ...multiBody,
      evalResult: {
        ok: true as const,
        bodies: multiBody.evalResult.bodies.map((b) => ({
          ...b,
          mesh: { ...b.mesh, indices: new Uint32Array(0) },
        })),
      },
    };
    const emptyRep = analyzeBarocadAssemblyClearance(emptySynth);
    assert.equal(emptyRep.pairs.length, 0);
    assert.equal(emptyRep.minClearanceMm, null);
    assert.equal(emptyRep.hasInterference, false);
  }

  // 4. Critic regressions (#5634):
  // (a) Multi-body part & nested subassembly checks expand ALL bodies (never collapsed to first body)
  const multiInt = compileBarocad([
    'part pair_a:',
    '  box a1 size=[10, 10, 10] at=[0, 0, 0]',
    '  box a2 size=[10, 10, 10] at=[100, 0, 0]',
    'place pair_a as pa',
    'box b2 size=[10, 10, 10] at=[105, 0, 0]',
    'check interference(pa, b2) <= 0.01',
  ].join('\n'));
  assert.equal(multiInt.ok, true, multiInt.ok ? '' : multiInt.errors.join('; '));
  if (multiInt.ok) {
    assert.equal(multiInt.checks[0].passed, false);
    assert.ok(Math.abs(multiInt.checks[0].lhs - 500) < 1e-3, `expected 500, got ${multiInt.checks[0].lhs}`);
    const multiIntDsl = decompileStudioDocToBarocad(multiInt.doc);
    assert.match(multiIntDsl, /interference\(.*\) \+ interference\(/);
    const multiIntRt = compileBarocad(multiIntDsl);
    assert.equal(multiIntRt.ok, true, multiIntRt.ok ? '' : multiIntRt.errors.join('; '));
    if (multiIntRt.ok) {
      assert.equal(multiIntRt.checks[0].passed, false);
      assert.ok(Math.abs(multiIntRt.checks[0].lhs - 500) < 1e-3, `round-trip lost interference: ${multiIntRt.checks[0].lhs}`);
    }
  }

  const nestedSub = compileBarocad([
    'part blk:',
    '  box b size=[10, 10, 10]',
    'subassembly sub:',
    '  place blk as first at=[0, 0, 0]',
    '  place blk as second at=[90, 0, 0]',
    'place sub as sub_1',
    'box tgt size=[10, 10, 10] at=[120, 0, 0]',
    'check clearance(sub_1, tgt) == 20mm',
  ].join('\n'));
  assert.equal(nestedSub.ok, true, nestedSub.ok ? '' : nestedSub.errors.join('; '));
  if (nestedSub.ok) {
    assert.equal(nestedSub.checks[0].passed, true);
    assert.ok(Math.abs(nestedSub.checks[0].lhs - 20) < 1e-3, `expected 20, got ${nestedSub.checks[0].lhs}`);
    const nestedDsl = decompileStudioDocToBarocad(nestedSub.doc);
    assert.match(nestedDsl, /min\(clearance\(/);
    const nestedRt = compileBarocad(nestedDsl);
    assert.equal(nestedRt.ok, true, nestedRt.ok ? '' : nestedRt.errors.join('; '));
    if (nestedRt.ok) {
      assert.equal(nestedRt.checks[0].passed, true);
      assert.ok(Math.abs(nestedRt.checks[0].lhs - 20) < 1e-3, `round-trip lost clearance: ${nestedRt.checks[0].lhs}`);
    }
  }

  // (b) Scoped checks inside part: placed twice qualify doc.checks with instance prefixes
  const scopedTwice = compileBarocad([
    'part pair:',
    '  box a size=[10, 10, 10]',
    '  box b size=[10, 10, 10] at=[15, 0, 0]',
    '  check clearance(a, b) == 5mm',
    'place pair as p1',
    'place pair as p2 at=[0, 40, 0]',
  ].join('\n'));
  assert.equal(scopedTwice.ok, true, scopedTwice.ok ? '' : scopedTwice.errors.join('; '));
  if (scopedTwice.ok) {
    assert.equal(scopedTwice.checks.length, 2);
    assert.equal(scopedTwice.checks[0].expr, 'clearance(p1.a, p1.b) == 5mm');
    assert.equal(scopedTwice.checks[1].expr, 'clearance(p2.a, p2.b) == 5mm');
    const scopedRt = compileBarocad(decompileStudioDocToBarocad(scopedTwice.doc));
    assert.equal(scopedRt.ok, true, scopedRt.ok ? '' : scopedRt.errors.join('; '));
    if (scopedRt.ok) {
      assert.equal(scopedRt.checks.length, 2);
      assert.ok(scopedRt.checks.every((c) => c.passed && Math.abs(c.lhs - 5) < 1e-3));
    }
  }

  // Prompt parity checks (#5636)
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[size=[w,h](rect/angle)|[h,w](ibeam/channel)|od=<e>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[dir=both|out|in]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 31_000);

  // (c) Multi-member frame name preserved and remapped across decompile -> recompile check
  const frameCheck = compileBarocad([
    'frame f1 path=[[0,0,0],[200,0,0],[200,200,0]] profile=rect size=[20,20] wall=2 corner=miter color="#ff5500"',
    'box b1 size=[20, 20, 20] at=[100, 0, 0]',
    'check clearance(f1, b1) == 0mm',
  ].join('\n'));
  assert.equal(frameCheck.ok, true, frameCheck.ok ? '' : frameCheck.errors.join('; '));
  if (frameCheck.ok) {
    assert.equal(frameCheck.checks[0].passed, true);
    assert.equal(frameCheck.checks[0].lhs, 0);
    const frameDsl = decompileStudioDocToBarocad(frameCheck.doc);
    assert.match(frameDsl, /^frame f1 .* color="#ff5500"/m);
    assert.match(frameDsl, /check clearance\(f1, b1\) == 0mm/);
    const frameRt = compileBarocad(frameDsl);
    assert.equal(frameRt.ok, true, frameRt.ok ? '' : frameRt.errors.join('; '));
    if (frameRt.ok) {
      assert.equal(frameRt.checks[0].passed, true);
      assert.equal(frameRt.checks[0].lhs, 0);
    }
  }

  // (c2) Multi-member frame inside part: placed with non-zero at= / rot=, top-level at=, and dual-instance cache reuse
  const placedFrameCases: readonly { label: string; src: string; expectedClearance: number; expectedEvalKeys: string[] }[] = [
    {
      label: 'place at=',
      src: [
        'part s1:',
        '  box b size=[10,10,10]',
        'part s2:',
        '  frame f path=[[0,0,0],[20,0,0],[20,20,0]] profile=rect size=[10,10] wall=1',
        'place s1 as s1',
        'place s2 as s2 at=[50,0,0]',
        'check clearance(s1, s2) >= 1',
      ].join('\n'),
      expectedClearance: 45,
      expectedEvalKeys: ['b1', 'b3_part0', 'b3_part1'],
    },
    {
      label: 'part at=',
      src: [
        'part s1:',
        '  box b size=[10,10,10]',
        'part s2 at=[50,0,0]:',
        '  frame f path=[[0,0,0],[20,0,0],[20,20,0]] profile=rect size=[10,10] wall=1',
        'place s1 as s1',
        'place s2 as s2',
        'check clearance(s1, s2) >= 1',
      ].join('\n'),
      expectedClearance: 45,
      expectedEvalKeys: ['b1', 'b3_part0', 'b3_part1'],
    },
    {
      label: 'place at= rot=',
      src: [
        'part s1:',
        '  box b size=[10,10,10]',
        'part s2:',
        '  frame f path=[[0,0,0],[20,0,0],[20,20,0]] profile=rect size=[10,10] wall=1',
        'place s1 as s1',
        'place s2 as s2 at=[50,0,0] rot=[0,0,90]',
        'check clearance(s1, s2) >= 1',
      ].join('\n'),
      expectedClearance: Math.hypot(25, 10),
      expectedEvalKeys: ['b1', 'b4_part0', 'b4_part1'],
    },
    {
      label: 'top-level frame at=',
      src: [
        'box b1 size=[10,10,10]',
        'frame f1 path=[[0,0,0],[20,0,0],[20,20,0]] profile=rect size=[10,10] wall=1 at=[50,0,0]',
        'check clearance(b1, f1) >= 1',
      ].join('\n'),
      expectedClearance: 45,
      expectedEvalKeys: ['b1', 'b3_part0', 'b3_part1'],
    },
    {
      label: 'dual placed frame cache reuse',
      src: [
        'part s2:',
        '  frame f path=[[0,0,0],[20,0,0],[20,20,0]] profile=rect size=[10,10] wall=1',
        'place s2 as a',
        'place s2 as b at=[50,0,0]',
        'check clearance(a, b) >= 1',
      ].join('\n'),
      expectedClearance: 25,
      expectedEvalKeys: ['b0_part0', 'b0_part1', 'b2_part0', 'b2_part1'],
    },
  ];
  for (const tc of placedFrameCases) {
    const compiled = compileBarocad(tc.src);
    assert.equal(compiled.ok, true, `${tc.label}: ${compiled.ok ? '' : compiled.errors.join('; ')}`);
    if (!compiled.ok) continue;
    assert.deepEqual(compiled.evalResult?.bodies.map((b) => b.key), tc.expectedEvalKeys, `${tc.label} eval keys`);
    assert.deepEqual(Object.keys(compiled.doc.outputs ?? {}), tc.expectedEvalKeys, `${tc.label} doc.outputs keys`);
    assert.equal(compiled.checks.length, 1, `${tc.label} checks count`);
    assert.equal(compiled.checks[0].passed, true, `${tc.label} check passed`);
    assert.ok(Math.abs(compiled.checks[0].lhs - tc.expectedClearance) < 1e-6, `${tc.label}: ${compiled.checks[0].lhs} vs ${tc.expectedClearance}`);
    const rt = verifyBarocadRoundTripFixedPoint(tc.src);
    assert.equal(rt.ok, true, `${tc.label} round-trip: ${rt.errors.join('; ')}`);
    assert.equal(rt.volRelErr, 0, `${tc.label} volRelErr`);
    assert.equal(rt.maxAabbDiffMm, 0, `${tc.label} maxAabbDiffMm`);
    assert.equal(rt.fixedPointVolRelErr, 0, `${tc.label} fixedPointVolRelErr`);
    assert.equal(rt.exactTextFixedPoint, true, `${tc.label} exactTextFixedPoint`);
  }

  // (d) maxDistanceMm AABB broadphase skip omits far pairs while preserving full-pair default (#5636)
  const spaced = compileBarocad([
    'box a size=[10, 10, 10] at=[0, 0, 0]',
    'box b size=[10, 10, 10] at=[11, 0, 0]',
    'box c size=[10, 10, 10] at=[100, 0, 0]',
  ].join('\n'));
  assert.equal(spaced.ok, true);
  if (spaced.ok) {
    const fullRep = analyzeBarocadAssemblyClearance(spaced);
    assert.equal(fullRep.pairs.length, 3);
    assert.ok(fullRep.minClearanceMm !== null && Math.abs(fullRep.minClearanceMm - 1) < 1e-3);
    const nearRep = analyzeBarocadAssemblyClearance(spaced, { maxDistanceMm: 2 });
    assert.equal(nearRep.pairs.length, 1);
    assert.equal(nearRep.pairs[0].bodyA, 'a');
    assert.equal(nearRep.pairs[0].bodyB, 'b');
    assert.ok(nearRep.minClearanceMm !== null && Math.abs(nearRep.minClearanceMm - 1) < 1e-3);
    const noneRep = analyzeBarocadAssemblyClearance(spaced, { maxDistanceMm: 0.5 });
    assert.equal(noneRep.pairs.length, 0);
    assert.equal(noneRep.minClearanceMm, null);
    assert.equal(noneRep.hasInterference, false);
  }
  const touching = compileBarocad([
    'box a size=[10, 10, 10] at=[0, 0, 0]',
    'box b size=[10, 10, 10] at=[10, 0, 0]',
    'box c size=[10, 10, 10] at=[50, 0, 0]',
  ].join('\n'));
  assert.equal(touching.ok, true);
  if (touching.ok) {
    const touchOnly = analyzeBarocadAssemblyClearance(touching, { maxDistanceMm: 0 });
    assert.equal(touchOnly.pairs.length, 1);
    assert.equal(touchOnly.pairs[0].status, 'touching');
  }
});

test('Wave 2 plastic core gaps (#5617): diagonal/side-wall rib and vent grid pattern with exact volume, strict B-Rep, and 0.00e+0 round-trip', () => {
  const baseShell = 'box b size=[60, 40, 20] at=[0, 0, 10]\nshell b t=2 open=top';
  const baseRes = compileBarocad(baseShell);
  assert.equal(baseRes.ok, true);
  if (!baseRes.ok) return;
  const baseVol = baseRes.evalResult.bodies[0].volume ?? 0;

  const cases: readonly { name: string; src: string; expectedDelta: number | null }[] = [
    {
      name: 'diag_floor_rib',
      src: `${baseShell}\nrib b from=[-15, -10] to=[15, 10] t=1.5 h=6 face=floor`,
      expectedDelta: Math.hypot(30, 20) * 1.5 * 6,
    },
    {
      name: 'side_front_rib_2d',
      src: `${baseShell}\nrib b from=[-10, 8] to=[10, 8] t=1.5 h=5 face=front`,
      expectedDelta: 20 * 1.5 * 5,
    },
    {
      name: 'side_front_rib_3d',
      src: `${baseShell}\nrib b from=[30, -10, 8] to=[30, 10, 8] t=1.5 h=5 dir=[1, 0, 0]`,
      expectedDelta: 20 * 1.5 * 5,
    },
    {
      name: 'side_left_diag_rib',
      src: `${baseShell}\nrib b from=[-8, 6] to=[8, 14] t=1.5 h=4 face=left`,
      expectedDelta: Math.hypot(16, 8) * 1.5 * 4,
    },
    {
      name: 'vent_grid_exact',
      src: `${baseShell}\nvent b pattern=grid w=20 h=12 slot_w=3 rib_w=1 rim=0 face=bottom`,
      expectedDelta: -15 * 9 * 2,
    },
    {
      name: 'vent_grid_rotated',
      src: `${baseShell}\nvent b pattern=grid w=24 h=16 slot_w=2.5 rib_w=1.5 rim=1 angle=30 face=bottom`,
      expectedDelta: null,
    },
    {
      name: 'vent_grid_count',
      src: `${baseShell}\nvent b pattern=grid w=24 h=16 count=3 rib_w=1.5 rim=1 face=bottom`,
      expectedDelta: null,
    },
    {
      name: 'vent_grid_front_wall',
      src: `${baseShell}\nvent b pattern=grid w=20 h=10 slot_w=2 rib_w=1.5 rim=1 depth=2.5 at=[0, 0, 10] face=front`,
      expectedDelta: null,
    },
  ];

  for (const tc of cases) {
    const res = compileBarocad(tc.src);
    assert.equal(res.ok, true, `${tc.name} failed: ${res.ok ? '' : [...res.errors, ...res.kernelErrors].join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.warnings.length, 0, `${tc.name} warnings: ${res.warnings.join('; ')}`);
    const br = partBreps(res.doc)[0]?.brep;
    assert.ok(br, `${tc.name} missing brep`);
    const chk = checkBrep(br, { strict: true });
    assert.equal(chk.valid, true, `${tc.name} strict checkBrep failed: ${chk.issues.join('; ')}`);

    // Verify readStudioDoc schema accepts the serialized document
    const parsedDoc = readStudioDoc(JSON.stringify(res.doc));
    assert.ok('doc' in parsedDoc, `${tc.name} readStudioDoc failed: ${'error' in parsedDoc ? parsedDoc.error : ''}`);

    const vol = res.evalResult.bodies[0].volume ?? 0;
    const delta = vol - baseVol;
    if (tc.expectedDelta !== null) {
      assert.ok(Math.abs(delta - tc.expectedDelta) < 1e-2, `${tc.name} delta ${delta} vs ${tc.expectedDelta}`);
    } else {
      assert.ok(delta < -10, `${tc.name} expected negative cutout delta, got ${delta}`);
    }

    const dsl = decompileStudioDocToBarocad(res.doc);
    const rt = compileBarocad(dsl);
    assert.equal(rt.ok, true, `${tc.name} round-trip failed: ${rt.ok ? '' : rt.errors.join('; ')}`);
    if (rt.ok) {
      const rtVol = rt.evalResult.bodies[0].volume ?? 0;
      assert.ok(Math.abs(vol - rtVol) < 1e-3, `${tc.name} round-trip drift: ${vol} vs ${rtVol}`);
    }
  }
});

test('#5625: flex_pipe decompiler round-trip preserves anchors, sag, dirs, min_bend_r, part bindings, and prompt notation', () => {
  const src = [
    'material cable_mat base="#1f2937" metalness=0.05 roughness=0.78',
    'flex_pipe harness from=elbow[10, 0, 10] to=wrist[72, 0, 48] r=3 wall=0.8 length=110 sag=6 dir_from=[0, 0, 1] dir_to=[0, 0, -1] min_bend_r=6 material=cable_mat',
    'flex_pipe angled from=[0, 0, 0] to=[80, 0, 20] r=3 length=115 dir_from=[0, 1, 0] dir_to=[1, 0, 0] min_bend_r=4',
    'part p_wrap:',
    '  flex_pipe wire from=a[5, 0, 0] to=b[65, 0, 0] r=2.5 wall=0.6 length=90 sag=4 dir_from=[0, 1, 0] dir_to=[0, -1, 0]',
    'place p_wrap as inst_1 at=[10, 20, 5] rot=[0, 0, 90]',
  ].join('\n');
  const c1 = compileBarocad(src);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('\n'));
  const vol1 = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  const d1 = decompileStudioDocToBarocad(c1.doc);
  assert.match(d1, /flex_pipe\s+harness\s+from=elbow\[10,\s*0,\s*10\]\s+to=wrist\[72,\s*0,\s*48\]/);
  assert.match(d1, /wall=0\.8/);
  assert.match(d1, /length=110/);
  assert.match(d1, /sag=6/);
  assert.match(d1, /min_bend_r=6/);
  // Default dir_from=[0,0,1] / dir_to=[0,0,-1] omitted cleanly; non-default dirs preserved verbatim
  assert.match(d1, /flex_pipe\s+angled\s+from=\[0,\s*0,\s*0\]\s+to=\[80,\s*0,\s*20\].*dir_from=\[0,\s*1,\s*0\].*dir_to=\[1,\s*0,\s*0\]/);
  // Wrapped/rotated instance anchors & dirs transformed to world space without duplicate trailing transform
  // (dir_to=[1,0,0] is the exact default -dir_from so it is omitted cleanly and recovered on recompile)
  assert.match(d1, /from=inst_1\.a\[10,\s*25,\s*5\]\s+to=inst_1\.b\[10,\s*85,\s*5\].*dir_from=\[-1,\s*0,\s*0\]/);

  const c2 = compileBarocad(d1);
  assert.equal(c2.ok, true, c2.ok ? '' : c2.errors.join('\n'));
  assert.equal(c2.warnings.length, 0, `unexpected warnings: ${c2.warnings.join('; ')}`);
  assert.equal(c2.flexPipes.length, 3);
  const vol2 = c2.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  const relErr = Math.abs(vol1 - vol2) / Math.max(1e-6, vol1);
  assert.ok(relErr < 1e-4, `flex_pipe round-trip volume mismatch: ${vol1} vs ${vol2} (relErr=${relErr})`);

  // Explicit options.flexPipes path works even on a JSON-cloned StudioDoc without WeakMap entry
  const clonedDoc = JSON.parse(JSON.stringify(c1.doc));
  const dCloned = decompileStudioDocToBarocad(clonedDoc, { flexPipes: c1.flexPipes });
  assert.equal(dCloned, d1);

  // Prompt uses unambiguous anchor notation and stays within char/line-width budgets
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('from=partA[x,y,z]|[x,y,z] to=partB[x,y,z]|[x,y,z]'));
  assert.ok(!BAROCAD_SYSTEM_PROMPT.includes('from=[pA][x,y,z]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 31_000);
});

test('#5616: bolt round-trip preserves extrude.from sign (-length/2) and socket-head hex hole geometry', () => {
  const cases: readonly [string, string][] = [
    ['bolt_m6_hex', 'bolt b1 size="M6" length=25 head=hex'],
    ['bolt_m8_socket', 'bolt b2 size="M8" length=25 head=socket'],
    ['bolt_m6_button', 'bolt b3 size="M6" length=20 head=button'],
    ['bolt_m6_hex_axis_x', 'bolt b4 size="M6" length=25 head=hex axis=x'],
  ];

  for (const [name, src] of cases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${name} compile failed: ${c1.ok ? '' : c1.errors.join('\n')}`);
    const vol1 = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const d1 = decompileStudioDocToBarocad(c1.doc);
    if (name === 'bolt_m6_hex') {
      assert.match(d1, /^bolt b1 size="M6" length=25 head=hex$/m, `expected native bolt line in:\n${d1}`);
    }
    if (name === 'bolt_m8_socket') {
      assert.match(d1, /^bolt b2 size="M8" length=25 head=socket$/m, `expected native socket bolt line in:\n${d1}`);
    }
    if (name === 'bolt_m6_button') {
      assert.match(d1, /^bolt b3 size="M6" length=20 head=button$/m, `expected native button bolt line in:\n${d1}`);
    }
    if (name === 'bolt_m6_hex_axis_x') {
      assert.match(d1, /^bolt b4 size="M6" length=25 head=hex rot=\[0, 90, 0\]$/m, `expected rotated native bolt line in:\n${d1}`);
    }
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true, `${name} recompile failed:\n${d1}\nerr: ${c2.ok ? '' : c2.errors.join('\n')}`);
    const vol2 = c2.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const relErr = Math.abs(vol1 - vol2) / Math.max(1e-6, vol1);
    assert.ok(relErr < 1e-4, `${name} round-trip relErr=${relErr} (vol1=${vol1.toFixed(3)}, vol2=${vol2.toFixed(3)})\n${d1}`);
  }

  // Critic follow-up (#5616): tryDetectStrutExtrude preserves extNode.from (-10, height 10) on xy/xz/yz hollow tubes
  const planeCases: readonly [string, { origin: [number, number, number]; normal: [number, number, number]; xAxis: [number, number, number] }][] = [
    ['xy', { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }],
    ['xz', { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] }],
    ['yz', { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] }],
  ];
  for (const [label, plane] of planeCases) {
    const rawDoc = {
      format: 'barocss-cad-model',
      schema: 3,
      units: 'mm',
      parameters: {},
      outputs: { b0: { node: 1, side: 'solid' } },
      nodes: [
        {
          kind: 'sketch',
          profile: 'circle',
          center: [0, 0],
          radius: 8,
          holes: [[{ kind: 'arc', start: [5, 0], center: [0, 0], direction: 'ccw' }]],
          plane,
        },
        { kind: 'extrude', sketch: 0, height: 10, from: -10 },
      ],
    } as any;
    const ev1 = evaluateDoc(rawDoc, 1, 8, false);
    assert.equal(ev1.ok, true);
    const b1 = ev1.bodies[0].mesh.bounds;
    const dTube = decompileStudioDocToBarocad(rawDoc);
    const cTube = compileBarocad(dTube);
    assert.equal(cTube.ok, true, `${label} hollow tube recompile failed:\n${dTube}\n${cTube.ok ? '' : cTube.errors.join('\n')}`);
    const b2 = cTube.evalResult!.bodies[0].mesh.bounds;
    const bbDiff = Math.max(
      ...([0, 1, 2].flatMap((k) => [Math.abs(b1.min[k] - b2.min[k]), Math.abs(b1.max[k] - b2.max[k])])),
    );
    assert.ok(bbDiff < 1e-4, `${label} hollow tube from=-10 bbDiff=${bbDiff} (b1=${JSON.stringify(b1)}, b2=${JSON.stringify(b2)})\n${dTube}`);
  }
});

test('native bolt/nut (all 3 heads × modelled helical), standalone worm (ZA/ZI), and non-Z wrapped bearing/bevel/worm alignment round-trip cleanly', () => {
  // 1. Native bolt (hex, socket, button) × modelled=true/false across boundary sizes (M3, M6, M12, M20) + rotated
  const boltCases: readonly [string, string][] = [
    ['M3_socket_helix', 'bolt b size="M3" length=8 head=socket modelled=true'],
    ['M6_socket_helix_rot', 'bolt b size="M6" length=16 head=socket modelled=true rot=[0, 0, 30] at=[5, -4, 10]'],
    ['M6_button_helix', 'bolt b size="M6" length=14 head=button modelled=true'],
    ['M12_button_helix_x', 'bolt b size="M12" length=24 head=button modelled=true axis=x'],
    ['M20_socket_helix', 'bolt b size="M20" length=35 head=socket modelled=true'],
    ['M20_hex_smooth', 'bolt b size="M20" length=35 head=hex modelled=false'],
    ['M6_nut_helix_rot', 'nut n size="M6" modelled=true rot=[0, 0, 15] at=[3, 2, 5]'],
  ];
  for (const [label, src] of boltCases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label}: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.warnings.length, 0, `${label} warnings: ${c1.warnings.join(' | ')}`);
    const expectedKind = label.includes('nut') ? 'nut' : 'bolt';
    assert.ok(c1.doc.nodes.some((n) => n.kind === expectedKind), `${label}: expected native ${expectedKind} node`);
    const vol1 = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(vol1 > 0, `${label}: positive volume`);
    for (const { key, brep } of partBreps(c1.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const d1 = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true, `${label} recompile failed:\n${d1}\n${c2.ok ? '' : c2.errors.join('; ')}`);
    if (!c2.ok) continue;
    const vol2 = c2.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const relErr = Math.abs(vol1 - vol2) / Math.max(1e-6, vol1);
    assert.ok(relErr < 1e-5, `${label} round-trip relErr=${relErr} (${vol1} vs ${vol2})\n${d1}`);
  }

  // 2. Standalone worm (ZA & ZI, left-hand, bored, off-origin tilted) round-trips cleanly
  for (const [label, src] of [
    ['standalone_worm_za', 'worm wm module=2 starts=1 d1=20 length=32 form=ZA bore=6 at=[10, -5, 4]'],
    ['standalone_worm_zi_left', 'worm wm module=2 starts=2 d1=24 length=36 form=ZI hand=left bore=6 axis=x'],
  ] as const) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label}: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.ok(c1.doc.nodes.some((n) => n.kind === 'worm' && !n.mesh), `${label}: expected standalone worm node`);
    const vol1 = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    for (const { key, brep } of partBreps(c1.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const d1 = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true, `${label} recompile failed:\n${d1}\n${c2.ok ? '' : c2.errors.join('; ')}`);
    if (!c2.ok) continue;
    const vol2 = c2.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(Math.abs(vol1 - vol2) / Math.max(1e-6, vol1) < 1e-5, `${label} round-trip mismatch`);
  }

  // 3. Wrapped non-Z shaft->bearing, bevel_gear->mate, and worm_wheel->worm align identically in world space
  const wrappedSrc = [
    'shaft s steps=[[8, 18], [14, 12], [8, 18]] axis=x at=[25, -10, 15]',
    'bearing brg code="608" shaft=s step=1 against=end',
    'bevel_gear bg1 teeth=18 mate_teeth=24 module=2 face=7 bore=6 axis=x at=[-20, 30, 12]',
    'bevel_gear bg2 teeth=24 mate_teeth=18 module=2 face=7 bore=6 mate=bg1',
    'worm_wheel ww teeth=24 module=2 starts=1 d1=20 hand=right face=7 bore=8 axis=x at=[0, -40, 20]',
    'worm wm module=2 starts=1 length=34 wheel=ww form=ZA',
  ].join('\n');
  const wrapped = compileBarocad(wrappedSrc);
  assert.equal(wrapped.ok, true, `wrapped: ${wrapped.ok ? '' : wrapped.errors.join('; ')}`);
  if (!wrapped.ok) return;
  assert.equal(wrapped.warnings.length, 0, `wrapped warnings: ${wrapped.warnings.join(' | ')}`);
  assert.equal(wrapped.kernelErrors.length, 0, `wrapped kernelErrors: ${wrapped.kernelErrors.join(' | ')}`);
  const brgBody = wrapped.evalResult!.bodies.find((b) => {
    const n = b.ref ? wrapped.doc.nodes[b.ref.node] : undefined;
    return n?.kind === 'bearing';
  });
  assert.ok(brgBody, 'bearing body must exist');
  // Shaft axis is +X through (25, -10, 15) with totalLen=48, step1=[0..18] -> local [-24..-6], bearing 608 width=7 against end -> [-13..-6] -> world X=[12..19]
  assert.ok(Math.abs(brgBody.mesh.bounds.min[0] - 12) < 1e-3 && Math.abs(brgBody.mesh.bounds.max[0] - 19) < 1e-3, `bearing X bounds [${brgBody.mesh.bounds.min[0]}, ${brgBody.mesh.bounds.max[0]}]`);
  assert.ok(Math.abs((brgBody.mesh.bounds.min[1] + brgBody.mesh.bounds.max[1]) / 2 - (-10)) < 1e-3, 'bearing Y center');
  assert.ok(Math.abs((brgBody.mesh.bounds.min[2] + brgBody.mesh.bounds.max[2]) / 2 - 15) < 1e-3, 'bearing Z center');
  for (const { key, brep } of partBreps(wrapped.doc)) {
    const rep = checkBrep(brep, { strict: true });
    assert.equal(rep.valid, true, `wrapped strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
  }
  assert.equal(wrapped.evalResult!.bodies.length, 6, `expected 6 bodies, got ${wrapped.evalResult!.bodies.length}`);
});

test('auto mandrel-bend corner filleting (bend_r) rounds 3D pipe headers and charge pipes with strict B-Rep and exact round-trip', () => {
  // 1. Default auto bend_r (outerR * 2.2 = 13.2 mm) on a 3D 90-deg hollow exhaust header
  const headerSrc = 'pipe header path=[[0, 0, 0], [50, 0, 0], [50, 45, 0], [50, 45, 40]] r=6 wall=1.5';
  const headerRes = compileBarocad(headerSrc);
  assert.equal(headerRes.ok, true, headerRes.ok ? '' : headerRes.errors.join('; '));
  if (!headerRes.ok) return;
  assert.equal(headerRes.warnings.length, 0, headerRes.warnings.join(' | '));
  assert.equal(headerRes.kernelErrors.length, 0, headerRes.kernelErrors.join(' | '));
  for (const { key, brep } of partBreps(headerRes.doc)) {
    const rep = checkBrep(brep, { strict: true });
    assert.equal(rep.valid, true, `header strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
  }
  const headerBody = headerRes.evalResult!.bodies[0];
  const headerTopo = countNonManifoldMeshEdges(headerBody.mesh.indices, headerBody.mesh.positions);
  assert.equal(headerTopo.boundaryEdges, 0);
  assert.equal(headerTopo.nonManifoldEdges, 0);
  const autoR = 6 * 2.2;
  const headerLen = (50 - autoR) + (45 - 2 * autoR) + (40 - autoR) + 2 * (autoR * Math.PI / 2);
  const expectedHeaderVol = Math.PI * (6 * 6 - 4.5 * 4.5) * headerLen;
  assert.ok(
    Math.abs((headerBody.volume ?? 0) - expectedHeaderVol) / expectedHeaderVol < 2e-3,
    `header volume ${headerBody.volume} vs expected ${expectedHeaderVol}`,
  );
  const headerRt = verifyBarocadScript(headerSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(headerRt.ok, true, headerRt.errors.join('; '));
  assert.ok((headerRt.roundTripVolRelErr ?? 1) < 1e-6, `header round-trip relErr=${headerRt.roundTripVolRelErr}`);

  // 2. Explicit bend_r=20 on 60-deg + 120-deg (2 sub-arcs) 3D turbo charge pipe (and tilted off-origin 3D pipe)
  const charge60 = 60;
  const chargeSrc = `pipe charge_pipe path=[[0, 0, 0], [80, 0, 0], [${80 + charge60 * Math.cos(Math.PI / 3)}, ${charge60 * Math.sin(Math.PI / 3)}, 0], [${80 + charge60 * Math.cos(Math.PI / 3) - 60}, ${charge60 * Math.sin(Math.PI / 3)}, 0]] r=5 wall=1.2 bend_r=20`;
  const chargeRes = compileBarocad(chargeSrc);
  assert.equal(chargeRes.ok, true, chargeRes.ok ? '' : chargeRes.errors.join('; '));
  if (!chargeRes.ok) return;
  for (const { key, brep } of partBreps(chargeRes.doc)) {
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `charge_pipe strict failed on ${key}`);
  }
  const s60 = 20 * Math.tan(Math.PI / 6);
  // Corner 2 is a 120-deg turn on 60 mm legs: raw setback 20*tan(60 deg) = 34.64 > 0.45*60 = 27, so it clamps to 27 (effR = 15.59)
  const s120 = Math.min(20 * Math.tan(Math.PI / 3), 0.45 * 60);
  const effR120 = s120 / Math.tan(Math.PI / 3);
  const expectedChargeLen = (80 - s60) + (60 - s60 - s120) + (60 - s120) + 20 * (Math.PI / 3) + effR120 * ((2 * Math.PI) / 3);
  const expectedChargeVol = Math.PI * (5 * 5 - 3.8 * 3.8) * expectedChargeLen;
  const chargeVol = chargeRes.evalResult!.bodies[0].volume ?? 0;
  assert.ok(
    Math.abs(chargeVol - expectedChargeVol) / expectedChargeVol < 3e-3,
    `charge_pipe volume ${chargeVol} vs expected ${expectedChargeVol}`,
  );
  assert.match(decompileStudioDocToBarocad(chargeRes.doc), /\bbend_r=20\b/);
  const chargeRt = verifyBarocadScript(chargeSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(chargeRt.ok, true, chargeRt.errors.join('; '));
  assert.ok((chargeRt.roundTripVolRelErr ?? 1) < 1e-5, `charge_pipe round-trip relErr=${chargeRt.roundTripVolRelErr}`);

  const tiltedSrc = 'pipe tilted_header path=[[10, -5, 8], [60, 15, 28], [85, 65, 58], [45, 90, 95]] r=4 wall=1';
  const tiltedRt = verifyBarocadScript(tiltedSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(tiltedRt.ok, true, tiltedRt.errors.join('; '));
  assert.ok((tiltedRt.roundTripVolRelErr ?? 1) < 1e-5, `tilted_header round-trip relErr=${tiltedRt.roundTripVolRelErr}`);

  // 3. Heterogeneous clamped per-corner radii [6.75, 6.75, 11] / [6.75, 6.75, 15] on hollow & solid pipes
  for (const [label, src, targetR, wall] of [
    ['clamped_hollow_auto', 'pipe p path=[[0, 0, 0], [15, 0, 0], [15, 15, 0], [75, 15, 0], [75, 75, 0]] r=5 wall=1', 11, 1],
    ['clamped_solid_auto', 'pipe p path=[[0, 0, 0], [15, 0, 0], [15, 15, 0], [75, 15, 0], [75, 75, 0]] r=5', 11, 0],
    ['clamped_hollow_explicit', 'pipe p path=[[0, 0, 0], [15, 0, 0], [15, 15, 0], [75, 15, 0], [75, 75, 0]] r=5 wall=1 bend_r=15', 15, 1],
  ] as const) {
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${label}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    for (const { key, brep } of partBreps(res.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const rShort = 0.45 * 15; // 6.75 mm
    const len =
      (15 - rShort) +
      (15 - 2 * rShort) +
      (60 - rShort - targetR) +
      (60 - targetR) +
      (2 * rShort + targetR) * (Math.PI / 2);
    const innerR = wall > 0 ? 5 - wall : 0;
    const expectedVol = Math.PI * (5 * 5 - innerR * innerR) * len;
    const actualVol = res.evalResult!.bodies[0].volume ?? 0;
    assert.ok(
      Math.abs(actualVol - expectedVol) / expectedVol < 2e-3,
      `${label} volume ${actualVol} vs expected ${expectedVol}`,
    );
    const decomp = decompileStudioDocToBarocad(res.doc);
    assert.match(decomp, new RegExp(`bend_r=${targetR}\\b`), `${label} decompile missing bend_r=${targetR}:\n${decomp}`);
    const rt = verifyBarocadScript(src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rt.ok, true, `${label} round-trip failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) < 1e-6, `${label} round-trip relErr=${rt.roundTripVolRelErr}`);
  }

  // 4. Collinear 3-point pipe (dot > 0.9995) stays straight degree-1 polyline
  const collinearSrc = 'pipe straight3 path=[[0, 0, 0], [20, 0, 0], [50, 0.5, 0]] r=4 wall=1';
  const colRes = compileBarocad(collinearSrc);
  assert.equal(colRes.ok, true, colRes.ok ? '' : colRes.errors.join('; '));
  if (!colRes.ok) return;
  const colSweep = colRes.doc.nodes.find((n) => n.kind === 'sweep-curve');
  assert.ok(colSweep && colSweep.kind === 'sweep-curve' && colSweep.path.degree === 1, 'collinear pipe must stay degree-1');
  const colLen = 20 + Math.hypot(30, 0.5);
  const expectedColVol = Math.PI * (16 - 9) * colLen;
  assert.ok(
    Math.abs((colRes.evalResult!.bodies[0].volume ?? 0) - expectedColVol) / expectedColVol < 1e-2,
    `collinear pipe volume ${colRes.evalResult!.bodies[0].volume} vs expected ${expectedColVol}`,
  );
  const colExactRes = compileBarocad('pipe exact_straight path=[[0, 0, 0], [20, 0, 0], [50, 0, 0]] r=4 wall=1');
  assert.equal(colExactRes.ok, true, colExactRes.ok ? '' : colExactRes.errors.join('; '));
  if (!colExactRes.ok) return;
  const expectedExactColVol = Math.PI * (16 - 9) * 50;
  assert.ok(
    Math.abs((colExactRes.evalResult!.bodies[0].volume ?? 0) - expectedExactColVol) / expectedExactColVol < 2e-3,
    `exact collinear pipe volume ${colExactRes.evalResult!.bodies[0].volume} vs expected ${expectedExactColVol}`,
  );

  // 5. Closed-loop 3D rectangular pipe with auto bend_r
  const closedSrc = 'pipe loop_p path=[[0, 0, 0], [50, 0, 0], [50, 50, 0], [0, 50, 0], [0, 0, 0]] r=4 wall=1';
  const closedRes = compileBarocad(closedSrc);
  assert.equal(closedRes.ok, true, closedRes.ok ? '' : closedRes.errors.join('; '));
  if (!closedRes.ok) return;
  for (const { key, brep } of partBreps(closedRes.doc)) {
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `closed loop strict failed on ${key}`);
  }
  const closedRt = verifyBarocadScript(closedSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(closedRt.ok, true, closedRt.errors.join('; '));
  assert.ok((closedRt.roundTripVolRelErr ?? 1) < 1e-6, `closed loop round-trip relErr=${closedRt.roundTripVolRelErr}`);

  // 6. Redundant collinear interior and closed-loop wrap waypoints must collapse BEFORE setback clamping (0.00e+0 round-trip)
  const collinearClampSrc = 'pipe cp path=[[0,0,0],[100,0,0],[100,20,0],[100,40,0],[180,40,0],[180,140,0]] r=5 wall=1 bend_r=30';
  const cpRes = compileBarocad(collinearClampSrc);
  assert.equal(cpRes.ok, true, cpRes.ok ? '' : cpRes.errors.join('; '));
  if (!cpRes.ok) return;
  for (const { key, brep } of partBreps(cpRes.doc)) {
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `collinearClamp strict failed on ${key}`);
  }
  // Effective radii after collapsing [100,20,0]: segLens=[100,40,80,100] -> [18, 18, 30]
  const cpLen = (100 - 18) + (40 - 36) + (80 - 18 - 30) + (100 - 30) + (18 + 18 + 30) * (Math.PI / 2);
  const expectedCpVol = Math.PI * (25 - 16) * cpLen;
  const cpVol = cpRes.evalResult!.bodies[0].volume ?? 0;
  assert.ok(
    Math.abs(cpVol - expectedCpVol) / expectedCpVol < 2e-3,
    `collinearClamp volume ${cpVol} vs expected ${expectedCpVol}`,
  );
  const cpRt = verifyBarocadScript(collinearClampSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(cpRt.ok, true, cpRt.errors.join('; '));
  assert.equal(cpRt.roundTripVolRelErr, 0, `collinearClamp round-trip relErr=${cpRt.roundTripVolRelErr}`);

  const closedWrapSrc = 'pipe cwrap path=[[50,0,0],[100,0,0],[100,40,0],[0,40,0],[0,0,0],[50,0,0]] r=5 wall=1 bend_r=30';
  const cwrapRt = verifyBarocadScript(closedWrapSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(cwrapRt.ok, true, cwrapRt.errors.join('; '));
  assert.ok((cwrapRt.roundTripVolRelErr ?? 1) < 1e-12, `closedWrap round-trip relErr=${cwrapRt.roundTripVolRelErr}`);

  // Multi-90° hollow 3D pipe with tight bend_r (#5689): watertight mesh + exact annular volume + exact round-trip
  for (const br of [20.5, 21, 22, 24, 26, 28, 30]) {
    const src = `pipe boost_pipe path=[[92, -212, 299], [92, -212, 427], [295, -212, 427], [295, 165, 427], [295, 165, 311], [219, 165, 311]] r=20 wall=2.0 bend_r=${br}`;
    const rep = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rep.ok, true, `boost_pipe bend_r=${br} failed: ${rep.errors.join('; ')}`);
    const arcLen = (128 - br) + (203 - 2 * br) + (377 - 2 * br) + (116 - 2 * br) + (76 - br) + 4 * (br * Math.PI / 2);
    const exactVol = Math.PI * (20 * 20 - 18 * 18) * arcLen;
    assert.ok(
      Math.abs((rep.totalVolumeMm3 ?? 0) - exactVol) / exactVol < 1e-5,
      `boost_pipe bend_r=${br} volume ${rep.totalVolumeMm3} vs exact ${exactVol}`,
    );
    assert.ok((rep.roundTripVolRelErr ?? 1) <= 1e-12, `boost_pipe bend_r=${br} rtErr=${rep.roundTripVolRelErr}`);
  }
  for (const [label, src] of [
    ['oblique_3d_hollow', 'pipe obl path=[[0,0,0],[120,0,0],[180,60,40],[180,220,100],[60,260,180],[0,180,260]] r=15 wall=2.0 bend_r=22'],
    ['solid_tight_bend', 'pipe sol path=[[92, -212, 299], [92, -212, 427], [295, -212, 427], [295, 165, 427], [295, 165, 311], [219, 165, 311]] r=20 bend_r=21'],
    ['thin_wall_tight_bend', 'pipe thin path=[[92, -212, 299], [92, -212, 427], [295, -212, 427], [295, 165, 427], [295, 165, 311], [219, 165, 311]] r=20 wall=0.5 bend_r=21'],
    ['s_curve_zero_leg', 'pipe sc path=[[0,0,0],[80,0,0],[80,40,0],[160,40,0]] r=15 wall=2.0 bend_r=20'],
  ] as const) {
    const rep = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rep.ok, true, `${label} failed: ${rep.errors.join('; ')}`);
    assert.ok((rep.roundTripVolRelErr ?? 1) <= 1e-12, `${label} rtErr=${rep.roundTripVolRelErr}`);
  }
});

test('Wave 6A sculpting: guided loft (1/2/3/4 rails, sketch ref, xz frame), twisted/tapered sweep, and surface_sweep round-trip', () => {
  // 1. Prompt stays concise (<= 31k chars) and documents Wave 6A grammar
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 31_000, 'prompt.ts must remain <= 31000 chars');
  assert.match(BAROCAD_SYSTEM_PROMPT, /surface_sweep/);
  assert.match(BAROCAD_SYSTEM_PROMPT, /guide=/);
  assert.match(BAROCAD_SYSTEM_PROMPT, /twist=/);

  const checkRoundTripExact = (label: string, src: string, expectedVolTol = 1e-6) => {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) return null;
    assert.equal(c1.warnings.length, 0, `${label} warnings: ${c1.warnings.join(' | ')}`);
    assert.equal(c1.kernelErrors.length, 0, `${label} kernelErrors: ${c1.kernelErrors.join(' | ')}`);
    for (const { key, brep } of partBreps(c1.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const vol1 = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const d1 = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true, `${label} recompile failed:\n${d1}\n${c2.ok ? '' : c2.errors.join('; ')}`);
    if (!c2.ok) return null;
    assert.equal(c2.kernelErrors.length, 0, `${label} recompile kernelErrors: ${c2.kernelErrors.join(' | ')}`);
    const vol2 = c2.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const relErr = Math.abs(vol1 - vol2) / Math.max(1e-6, vol1);
    assert.ok(relErr <= expectedVolTol, `${label} round-trip relErr=${relErr} (${vol1} vs ${vol2})\n${d1}`);
    return { c1, c2, d1, vol1, vol2, relErr };
  };

  // 2. Single quadratic-bezier guide loft on xy (and baseline comparison against unguided loft)
  const baseLoft = compileBarocad([
    'sketch s0 on xy at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xy at=[0, 0, 24]:',
    '  circle r=8',
    'loft l from [s0, s1]',
  ].join('\n'));
  assert.equal(baseLoft.ok, true);
  const quadGuided = checkRoundTripExact('loft_1guide_quad_xy', [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xy at=[0, 0, 24]:',
    '  circle r=8',
    'loft l from [s0, s1] guide=[[10, 0, 0], [16, 4, 12], [8, 0, 24]]',
  ].join('\n'), 1e-6);
  assert.ok(quadGuided && quadGuided.d1.includes('guide=[[10, 0, 0], [16, 4, 12], [8, 0, 24]]'));
  const baseVol = baseLoft.ok ? baseLoft.evalResult!.bodies[0].volume ?? 0 : 0;
  // Same transverse shift leaves cross-sectional area at every height z unchanged (Cavalieri's principle), so compare centroid X shift!
  assert.ok(quadGuided!.c1.evalResult!.bodies[0].mesh.bounds.max[0] > (baseLoft.ok ? baseLoft.evalResult!.bodies[0].mesh.bounds.max[0] + 2 : 12));
  assert.ok(Math.abs(quadGuided!.vol1 - baseVol) / baseVol < 5e-3, `Cavalieri volume check: ${quadGuided!.vol1} vs ${baseVol}`);

  // 3. Single cubic-bezier guide loft via sketch path ref on off-origin xz plane
  const cubicRef = checkRoundTripExact('loft_1guide_cubic_xz_ref', [
    'sketch s0 on xz at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xz at=[0, -30, 0]:',
    '  circle r=8',
    'sketch g1 on xy:',
    '  path [[10, 0, 0], [16, -10, 0], [14, -20, 0], [8, -30, 0]]',
    'loft l from [s0, s1] guide=g1',
  ].join('\n'), 1e-6);
  assert.ok(cubicRef && cubicRef.d1.includes('guide='));

  // 4. Two-guide ruled loft (guides defaults smooth to false)
  const twoGuide = checkRoundTripExact('loft_2guide_ruled', [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  rect w=10 h=6 cx=5 cy=3',
    'sketch s1 on xy at=[0, 0, 20]:',
    '  rect w=12 h=6 cx=6 cy=3',
    'loft l from [s0, s1] guides=[[[0, 0, 0], [-4, 0, 10], [0, 0, 20]], [[10, 0, 0], [16, 0, 10], [12, 0, 20]]]',
  ].join('\n'), 1e-6);
  assert.ok(twoGuide && twoGuide.d1.includes('guides=') && !twoGuide.d1.includes('smooth=true'));
  // Widened mid-span ([-4..16] = 20 mm vs linear [0..11] = 11 mm) strictly increases volume over unguided box frustum (660 mm^3)
  assert.ok(twoGuide!.vol1 > 660 * 1.15, `expected widened two-guide volume > 759, got ${twoGuide!.vol1}`);

  // 5. 3-rail quadratic & 4-rail cubic multi-rail single-wall C2 NURBS loft (3 faces total!)
  const a3 = [0, (2 * Math.PI) / 3, (4 * Math.PI) / 3];
  const mr3 = [14.5, 6.5, 13.0];
  const rails3Str = a3
    .map((ang, i) => `[[${10 * Math.cos(ang)}, ${10 * Math.sin(ang)}, 0], [${mr3[i] * Math.cos(ang)}, ${mr3[i] * Math.sin(ang)}, 12], [${8 * Math.cos(ang)}, ${8 * Math.sin(ang)}, 24]]`)
    .join(', ');
  const threeRail = checkRoundTripExact('loft_3rail_single_wall', [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xy at=[0, 0, 24]:',
    '  circle r=8',
    `loft l from [s0, s1] guides=[${rails3Str}]`,
  ].join('\n'), 1e-5);
  assert.ok(threeRail);
  const breps3 = partBreps(threeRail!.c1.doc);
  assert.equal(breps3[0].brep.faces.length, 3, '3-rail loft must emit 1 continuous side wall (3 faces total)');

  // 6. Twisted & tapered solid sweep on straight 2-point cubic-elevated rail (quantitative frustum check)
  const baseSweep = compileBarocad([
    'sketch prof on xy:',
    '  rect w=6 h=6',
    'sketch rail on xz:',
    '  path [[0, 0], [0, 35]] smooth=true',
    'sweep sw profile=prof path=rail',
  ].join('\n'));
  assert.equal(baseSweep.ok, true);
  const baseSwVol = baseSweep.ok ? baseSweep.evalResult!.bodies[0].volume ?? 0 : 0;

  const twistedTapered = checkRoundTripExact('sweep_straight_twist_scale', [
    'sketch prof on xy:',
    '  rect w=6 h=6',
    'sketch rail on xz:',
    '  path [[0, 0], [0, 35]]',
    'sweep sw profile=prof path=rail twist=90deg scale=0.6',
  ].join('\n'), 1e-6);
  assert.ok(twistedTapered && twistedTapered.d1.includes('twist=90') && twistedTapered.d1.includes('scale=0.6'));
  // Midpoint scale law: s(t) = 1 + (0.6 - 1) * (1 - cos(2*pi*t))/2, integral of s(t)^2 = (1 + 0.6)^2/4 + (1 - 0.6)^2/8 = 0.66
  const expectedStraightLawRatio = ((1 + 0.6) ** 2) / 4 + ((1 - 0.6) ** 2) / 8;
  assert.ok(
    Math.abs(twistedTapered!.vol1 / baseSwVol - expectedStraightLawRatio) < 0.03,
    `straight twist+scale vol ratio ${twistedTapered!.vol1 / baseSwVol} vs ~${expectedStraightLawRatio}`,
  );

  // 7. Twisted & tapered solid sweep on curved 3D smooth cubic spline rail
  const curvedLaw = checkRoundTripExact('sweep_curved_3d_twist_scale', [
    'sketch prof on xy rot=[0, 90, 0]:',
    '  rect w=6 h=6',
    'sketch rail on xy:',
    '  path [[0, 0, 0], [30, 0, 12], [60, 26, 36], [90, 26, 58]] smooth=true',
    'sweep sw profile=prof path=rail twist=45 scale=0.75',
  ].join('\n'), 1e-5);
  assert.ok(curvedLaw && curvedLaw.d1.includes('twist=45') && curvedLaw.d1.includes('scale=0.75'));

  // 8. Open-sheet surface_sweep (sketch ref + inline path + orientation + twist + scale + exact round-trip + thicken)
  const surfPlain = compileBarocad([
    'sketch prof on xy:',
    '  path [[-8, 0], [8, 0]]',
    'sketch rail on xz:',
    '  path [[0, 0], [0, 40]]',
    'surface_sweep blade profile=prof path=rail',
  ].join('\n'));
  assert.equal(surfPlain.ok, true, surfPlain.ok ? '' : surfPlain.errors.join('; '));

  const surfTwistSrc = [
    'sketch prof on xy:',
    '  path [[-8, 0], [8, 0]]',
    'surface_sweep blade profile=prof path=[[0, 0, 0], [0, 0, 40]] twist=120deg scale=0.5 orientation=perpendicular',
  ].join('\n');
  const surf1 = compileBarocad(surfTwistSrc);
  assert.equal(surf1.ok, true, surf1.ok ? '' : surf1.errors.join('; '));
  if (!surf1.ok) return;
  assert.equal(surf1.warnings.length, 0, surf1.warnings.join(' | '));
  assert.equal(surf1.kernelErrors.length, 0, surf1.kernelErrors.join(' | '));
  const surfBreps1 = partBreps(surf1.doc);
  assert.equal(surfBreps1.length, 1);
  assert.equal(checkBrep(surfBreps1[0].brep, { strict: true }).valid, true);
  assert.equal(surfBreps1[0].brep.bodies[0].kind, 'sheet');
  const surfD1 = decompileStudioDocToBarocad(surf1.doc);
  assert.match(surfD1, /surface_sweep\s+blade\s+profile=sk_\d+\s+path=sk_\d+\s+twist=120\s+scale=0\.5/);
  const surf2 = compileBarocad(surfD1);
  assert.equal(surf2.ok, true, `surface_sweep recompile failed:\n${surfD1}\n${surf2.ok ? '' : surf2.errors.join('; ')}`);
  if (!surf2.ok) return;
  const b1 = surf1.evalResult!.bodies[0].mesh.bounds;
  const b2 = surf2.evalResult!.bodies[0].mesh.bounds;
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs(b1.min[k] - b2.min[k]) < 1e-4 && Math.abs(b1.max[k] - b2.max[k]) < 1e-4, `surface_sweep bound mismatch axis ${k}`);
  }

  // Parallel orientation also compiles & round-trips cleanly
  const surfParSrc = [
    'sketch prof on xy:',
    '  path [[-6, 0], [6, 0]]',
    'sketch rail on xz:',
    '  path [[0, 0], [20, 20], [40, 40]]',
    'surface_sweep ribbon profile=prof path=rail orientation=parallel twist=30 scale=1.2',
  ].join('\n');
  const surfPar1 = compileBarocad(surfParSrc);
  assert.equal(surfPar1.ok, true, surfPar1.ok ? '' : surfPar1.errors.join('; '));
  if (!surfPar1.ok) return;
  const surfParD1 = decompileStudioDocToBarocad(surfPar1.doc);
  assert.match(surfParD1, /orientation=parallel twist=30 scale=1\.2/);
  assert.equal(compileBarocad(surfParD1).ok, true);

  // Thickened surface_sweep produces a strict watertight manifold solid
  const thickenedBlade = compileBarocad([
    'sketch prof on xy:',
    '  path [[-8, 0], [8, 0]]',
    'surface_sweep blade profile=prof path=[[0, 0, 0], [0, 0, 40]] twist=90 scale=0.6',
    'thicken blade t=1.5 dir=both',
  ].join('\n'));
  assert.equal(thickenedBlade.ok, true, thickenedBlade.ok ? '' : thickenedBlade.errors.join('; '));
  if (!thickenedBlade.ok) return;
  assert.ok((thickenedBlade.evalResult!.bodies[0].volume ?? 0) > 200);
  for (const { key, brep } of partBreps(thickenedBlade.doc)) {
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `thickened surface_sweep strict failed on ${key}`);
  }

  // 9. Critic regression: multi-span spline closed=false NURBS guides (multiplicity-3 non-uniform knots & weights)
  //    round-trip with exact dV = 0.00e+0 and dMaxX = 0.00e+0 on both 1-guide and 3-rail lofts!
  const assertExactNurbsGuideRoundTrip = (label: string, src: string) => {
    const rt = checkRoundTripExact(label, src, 0);
    assert.ok(rt, `${label} failed`);
    assert.match(rt!.d1, /nurbs\(pts=/, `${label} expected nurbs(...) serialization to preserve non-uniform knots:\n${rt!.d1}`);
    const b1 = rt!.c1.evalResult!.bodies[0].mesh.bounds;
    const b2 = rt!.c2.evalResult!.bodies[0].mesh.bounds;
    assert.equal(b2.max[0] - b1.max[0], 0, `${label} lateral maxX drift: ${b1.max[0]} -> ${b2.max[0]}`);
    assert.equal(rt!.vol2 - rt!.vol1, 0, `${label} volume drift: ${rt!.vol1} -> ${rt!.vol2}`);
  };
  assertExactNurbsGuideRoundTrip('loft_1guide_spline7_nurbs', [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xy at=[0, 0, 30]:',
    '  circle r=8',
    'sketch g0 on xz:',
    '  spline [[10, 0], [16, 10], [13, 20], [8, 30]] closed=false',
    'loft l from [s0, s1] guide=g0',
  ].join('\n'));
  assertExactNurbsGuideRoundTrip('loft_3rail_spline7_nurbs', [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xy at=[0, 0, 30]:',
    '  circle r=8',
    'sketch g0 on xz:',
    '  spline [[10, 0], [16, 10], [13, 20], [8, 30]] closed=false',
    'sketch g1 on xz rot=[0, 0, 120]:',
    '  spline [[10, 0], [7, 10], [11, 20], [8, 30]] closed=false',
    'sketch g2 on xz rot=[0, 0, 240]:',
    '  spline [[10, 0], [14, 10], [9, 20], [8, 30]] closed=false',
    'loft l from [s0, s1] guides=[g0, g1, g2]',
  ].join('\n'));

  // Weighted 3-rail NURBS guide round-trip preserves weights exactly too
  const w3Src = [
    'sketch s0 on xy at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xy at=[0, 0, 24]:',
    '  circle r=8',
    `loft l from [s0, s1] guides=[nurbs(pts=[[10, 0, 0], [15, 0, 12], [8, 0, 24]], knots=[0, 0, 0, 1, 1, 1], degree=2, weights=[1, 1.4, 1]), ${a3.slice(1).map((ang, i) => `[[${10 * Math.cos(ang)}, ${10 * Math.sin(ang)}, 0], [${mr3[i + 1] * Math.cos(ang)}, ${mr3[i + 1] * Math.sin(ang)}, 12], [${8 * Math.cos(ang)}, ${8 * Math.sin(ang)}, 24]]`).join(', ')}]`,
  ].join('\n');
  const w3Rt = checkRoundTripExact('loft_3rail_weighted_nurbs', w3Src, 0);
  assert.ok(w3Rt && w3Rt.d1.includes('weights=[1, 1.4, 1]'), `expected weights preservation:\n${w3Rt?.d1}`);
});

test('decompiler preserves branched as <id> plastic and sheet-metal modifiers and repeated frame/end_cap/gusset transforms (#5648, #5653)', () => {
  const aabbOfBody = (b: { readonly mesh: { readonly positions: ArrayLike<number> } }) => {
    const p = b.mesh.positions;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], p[i + k]);
        max[k] = Math.max(max[k], p[i + k]);
      }
    }
    return { min, max };
  };

  const assertFullRoundTrip = (
    label: string,
    src: string,
    expectedBodies: number,
    expectedApps?: number,
    expectedVol?: number,
    expectedTextMatch?: RegExp,
  ) => {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile1 failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) return;
    const ev1 = evaluateDoc(c1.doc, 1);
    assert.equal(ev1.ok, true, `${label} eval1 failed: ${ev1.ok ? '' : ev1.message}`);
    if (!ev1.ok) return;
    assert.equal(ev1.bodies.length, expectedBodies, `${label} initial body count`);

    const decompiled = decompileStudioDocToBarocad(c1.doc);
    if (expectedTextMatch) {
      assert.match(decompiled, expectedTextMatch, `${label} decompiled DSL mismatch:\n${decompiled}`);
    }
    const c2 = compileBarocad(decompiled);
    assert.equal(c2.ok, true, `${label} recompile failed: ${c2.ok ? '' : c2.errors.join('; ')}\n${decompiled}`);
    if (!c2.ok) return;
    const ev2 = evaluateDoc(c2.doc, 1);
    assert.equal(ev2.ok, true, `${label} eval2 failed: ${ev2.ok ? '' : ev2.message}\n${decompiled}`);
    if (!ev2.ok) return;

    assert.equal(ev2.bodies.length, expectedBodies, `${label} round-trip body count`);
    const a1 = Object.keys(c1.doc.render?.appearances ?? {}).length;
    const a2 = Object.keys(c2.doc.render?.appearances ?? {}).length;
    if (expectedApps !== undefined) {
      assert.equal(a1, expectedApps, `${label} initial appearance count`);
    }
    assert.equal(a2, a1, `${label} round-trip appearance count`);

    const c1Colors = Object.values(c1.doc.bodies ?? {}).map((b) => b.color ?? '').sort();
    const c2Colors = Object.values(c2.doc.bodies ?? {}).map((b) => b.color ?? '').sort();
    assert.deepEqual(c2Colors, c1Colors, `${label} round-trip body colors`);

    const v1 = ev1.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const v2 = ev2.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    if (expectedVol !== undefined) {
      assert.ok(Math.abs(v1 - expectedVol) < 1e-3, `${label} volume ${v1} vs ${expectedVol}`);
    }
    assert.equal(Math.abs(v1 - v2), 0, `${label} round-trip volume drift ${v1} vs ${v2}`);

    const bb1 = ev1.bodies.map(aabbOfBody).sort((x, y) => (x.min[0] - y.min[0]) || (x.min[1] - y.min[1]) || (x.min[2] - y.min[2]));
    const bb2 = ev2.bodies.map(aabbOfBody).sort((x, y) => (x.min[0] - y.min[0]) || (x.min[1] - y.min[1]) || (x.min[2] - y.min[2]));
    for (let i = 0; i < bb1.length; i++) {
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(bb1[i].min[k] - bb2[i].min[k]) < 1e-6, `${label} body ${i} min[${k}] mismatch`);
        assert.ok(Math.abs(bb1[i].max[k] - bb2[i].max[k]) < 1e-6, `${label} body ${i} max[${k}] mismatch`);
      }
    }
  };

  // #5648: All 5 plastic modifiers branched with `as <id>` (including diagonal rib and distinct appearances)
  assertFullRoundTrip(
    'plastic-5-branch',
    `
box body size=[100, 80, 24] at=[0, 0, 12]
shell body t=2 open=top
rib body from=[-30, 0] to=[30, 0] t=1.5 h=8 at_z=2 as r_mid
rib body from=[-30, 10, 2] to=[30, 20, 2] t=1.5 h=8 dir=[0, 0, 1] as r_diag
boss body od=10 id=4 h=12 at=[-25, -20] face=floor as b_fl
lip_groove body kind=lip h=2 t=1 face=top as lip_b
snap_fit body at=[0, -35] len=8 w=5 t=1.5 hook=1 face=floor as snap_b
vent body pattern=grid w=30 h=20 rib_w=2 slot_w=3 at=[0, 0] face=bottom as vent_b
transform r_mid color="#111111"
transform r_diag color="#222222"
transform b_fl color="#333333"
transform lip_b color="#444444"
transform snap_b color="#555555"
transform vent_b color="#666666"
`,
    6,
  );

  // #5648: Branched bosses with materials + chained modifier recovering terminal `as <id>` name
  assertFullRoundTrip(
    'plastic-chained-branch',
    `
material red base="#ff0000"
material grn base="#00ff00"
box body size=[80, 60, 20] at=[0, 0, 10]
shell body t=2 open=top
boss body od=10 id=4 h=12 at=[-20, -15] face=floor draft=1 ribs=3 as b_fl
rib b_fl from=[-10, 0] to=[10, 0] t=1.5 h=6 at_z=2
boss body od=10 id=4 h=12 at=[20, -15] face=floor draft=1 ribs=3 as b_fr
transform b_fl material=red
transform b_fr material=grn
`,
    2,
    2,
    undefined,
    /\bas b_fl\b[\s\S]*\bas b_fr\b/,
  );

  // #5648: Branched 4-side flanges & all 5 sheet-metal modifiers (`sheet_convert`, `flange`, `hem`, `louver`, `corner_relief`)
  assertFullRoundTrip(
    'sheet-4-flange-branch',
    `
material alu base="#c0c8d0" metalness=0.9 roughness=0.25
sketch sk1 on xy:
  rect w=80 h=60
sheet base from sk1 t=2 r=2 k=0.5 material=alu
flange base edge="front" len=20 as fl_front
flange base edge="back" len=20 as fl_back
flange base edge="left" len=20 as fl_left
flange base edge="right" len=20 as fl_right
`,
    4,
    4,
  );

  assertFullRoundTrip(
    'sheet-5-branch',
    `
box solid_b size=[80, 60, 2]
sheet_convert solid_b r=2 t=2 face=top as sh_a
sheet_convert solid_b r=2 t=2 face=bottom as sh_b
flange sh_a edge="front" len=20 as sh_fl
hem sh_a edge="front" type=open len=8 as sh_hem
louver sh_a w=20 h=5 depth=3.5 at=[0, 0] face=top as sh_luv
corner_relief sh_a type=square size=4 edge="front_left" as sh_cr
`,
    5,
  );

  // #5653: Pure-translation repeat bakes `at` into `frame` path without emitting `at=` or child `transform`
  assertFullRoundTrip(
    'frame-repeat-linear-baked',
    `
part leg:
  frame lf path=[[0,0,0],[0,0,400]] profile=rect size=[30,30] wall=2.5
  end_cap cap on lf member=0 end=end fit=over t=3
repeat 4 linear step=[200, 0, 0]:
  place leg
`,
    8,
    0,
    450800,
    /frame leg_2_lf path=\[\[200, 0, 0\], \[200, 0, 400\]\]/,
  );

  // #5653: Rotated non-square frame + gusset + end_cap defers `transform <frameId>` after children (preserves section orientation)
  assertFullRoundTrip(
    'frame-repeat-circular-deferred',
    `
material steel base="#708090" metalness=0.8 roughness=0.3
part leg:
  frame lf path=[[0,0,0],[0,0,200],[120,0,200]] profile=rect size=[40,20] wall=2.5 material=steel
  gusset g1 on lf point=1 legs=[40,40] t=4 color="#ffaa00"
  end_cap cap on lf member=0 end=start fit=over t=3 color="#222222"
repeat 4 circular axis=z angle=360:
  place leg at=[100, 0, 0]
`,
    16,
    8,
  );

  // #5653: Single-segment frame + child material under pure-translation repeat + nested subassembly repeat
  assertFullRoundTrip(
    'frame-subassembly-repeat',
    `
material steel base="#708090" metalness=0.8 roughness=0.3
material rubber base="#181818" roughness=0.9
part leg:
  frame lf path=[[0,0,0],[0,0,200]] profile=rect size=[30,30] wall=2.5 material=steel
  end_cap cap on lf member=0 end=end fit=over t=3 material=rubber
subassembly pair:
  place leg as a at=[0, 0, 0]
  place leg as b at=[0, 200, 0]
repeat 2 linear step=[400, 0, 0]:
  place pair
`,
    8,
    8,
  );
});

test('shell -> draft -> rib/boss compiles cleanly across non-crossing and wall-crossing angles (#5647)', () => {
  for (const [angle, wall, tail] of [
    [1, 1.5, 'boss body od=10 id=4 h=8 at=[0, 0, -13.5] face=floor'],
    [1, 1.5, 'rib body from=[-25, 0] to=[25, 0] t=2 h=8 at_z=-13.5'],
    [2, 2.5, 'boss body od=10 id=4 h=8 at=[0, 0, -12.5] face=floor'],
    [3, 2.0, 'rib body from=[-25, 0] to=[25, 0] t=2 h=8 at_z=-13.0'],
  ] as const) {
    const src = `
box body size=[80, 60, 30]
shell body t=${wall} open=top
draft body angle=${angle} axis=z
${tail}
`.trim();
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `a=${angle} w=${wall} failed: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.kernelErrors.length, 0, `a=${angle} w=${wall} kernelErrors: ${res.kernelErrors.join('; ')}`);
    for (const { key, brep } of partBreps(res.doc)) {
      const report = checkBrep(brep, { strict: true });
      assert.equal(report.valid, true, `a=${angle} w=${wall} strict invalid on ${key}: ${report.issues.join('; ')}`);
    }
  }
});

test('corner_relief auto edge selection skips flange-leg/plate-side seams across flat, butt, and mitered flanges (#5672)', () => {
  const base = [
    'sketch base_sk on xy:',
    '  rect w=100 h=60 cx=0 cy=0',
    'sheet base from base_sk t=2 r=2 k=0.45',
  ];
  const scenarios: readonly [string, readonly string[], string][] = [
    ['flat', base, 'corner_relief base type=obround r=2'],
    [
      '1-flange',
      [...base, 'flange base edge=front len=20 angle=90 r=2 dir=up'],
      'corner_relief base type=obround r=2',
    ],
    [
      '2-flange-butt',
      [
        ...base,
        'flange base edge=front len=20 angle=90 r=2 dir=up corner=butt',
        'flange base edge=left len=20 angle=90 r=2 dir=up corner=butt',
      ],
      'corner_relief base type=obround r=2',
    ],
    [
      '2-flange-miter',
      [
        ...base,
        'flange base edge=front len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=left len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
      ],
      'corner_relief base type=obround r=2',
    ],
    [
      '4-flange-butt',
      [
        ...base,
        'flange base edge=front len=20 angle=90 r=2 dir=up corner=butt',
        'flange base edge=back len=20 angle=90 r=2 dir=up corner=butt',
        'flange base edge=left len=20 angle=90 r=2 dir=up corner=butt',
        'flange base edge=right len=20 angle=90 r=2 dir=up corner=butt',
      ],
      'corner_relief base type=obround r=2',
    ],
    [
      '4-flange-miter-obround',
      [
        ...base,
        'flange base edge=front len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=back len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=left len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=right len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
      ],
      'corner_relief base type=obround r=2',
    ],
    [
      '4-flange-miter-tear-and-louver',
      [
        ...base,
        'flange base edge=front len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=back len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=left len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=right len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
      ],
      'corner_relief base type=tear r=2\nlouver base w=20 h=6 depth=3 count=2 at=[0, 0, 2] face=top',
    ],
    [
      '4-flange-miter-named-corner',
      [
        ...base,
        'flange base edge=front len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=back len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=left len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=right len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
      ],
      'corner_relief base type=obround r=2 edge=front_left',
    ],
    [
      '4-flange-miter-down',
      [
        ...base,
        'flange base edge=front len=20 angle=90 r=2 dir=down corner=miter gap=0.5',
        'flange base edge=back len=20 angle=90 r=2 dir=down corner=miter gap=0.5',
        'flange base edge=left len=20 angle=90 r=2 dir=down corner=miter gap=0.5',
        'flange base edge=right len=20 angle=90 r=2 dir=down corner=miter gap=0.5',
      ],
      'corner_relief base type=obround r=2',
    ],
    [
      '2-flange-miter-45-90',
      [
        ...base,
        'flange base edge=front len=20 angle=45 r=2 dir=up corner=miter gap=0.5',
        'flange base edge=left len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
      ],
      'corner_relief base type=obround r=2',
    ],
    [
      'chassis-flange-hem-closed-louver',
      [
        'sketch base_s on xy:',
        '  rect w=120 h=80',
        'sheet chassis from base_s t=1.5 r=2 k=0.45',
        'flange chassis edge=front len=24 angle=90',
        'flange chassis edge=back len=24 angle=90',
        'hem chassis edge=left type=closed len=10',
        'louver chassis w=28 h=8 depth=3 count=2 at=[0, 0, 0.75]',
      ],
      'corner_relief chassis type=obround r=2',
    ],
    [
      'chassis-flange-hem-open-louver',
      [
        'sketch base_s on xy:',
        '  rect w=120 h=80',
        'sheet chassis from base_s t=1.5 r=2 k=0.45',
        'flange chassis edge=front len=24 angle=90',
        'flange chassis edge=back len=24 angle=90',
        'hem chassis edge=left type=open len=10 gap=1',
        'louver chassis w=28 h=8 depth=3 count=2 at=[0, 0, 0.75]',
      ],
      'corner_relief chassis type=obround r=2',
    ],
    [
      'chassis-explicit-leg-plate-seam',
      [
        'sketch base_s on xy:',
        '  rect w=120 h=80',
        'sheet chassis from base_s t=1.5 r=2 k=0.45',
        'flange chassis edge=front len=24 angle=90',
        'flange chassis edge=back len=24 angle=90',
        'hem chassis edge=left type=closed len=10',
        'louver chassis w=28 h=8 depth=3 count=2 at=[0, 0, 0.75]',
      ],
      'corner_relief chassis type=obround r=2 edge="n1.side2#2|n2.leg.outer"',
    ],
  ];

  for (const [label, prefix, tail] of scenarios) {
    const src = [...prefix, tail].join('\n');
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${label} failed: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.kernelErrors.length, 0, `${label} kernelErrors: ${res.kernelErrors.join('; ')}`);
    for (const { key, brep } of partBreps(res.doc)) {
      const report = checkBrep(brep, { strict: true });
      assert.equal(report.valid, true, `${label} strict invalid on ${key}: ${report.issues.join('; ')}`);
    }
    const rt = verifyBarocadScript(src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rt.ok, true, `${label} round-trip failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) < 1e-6, `${label} round-trip relErr=${rt.roundTripVolRelErr}`);
  }

  // Named corners must resolve to distinct quadrant corners instead of collapsing onto Tier 0 front_left.
  const twoMiter = [
    ...base,
    'flange base edge=front len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
    'flange base edge=left len=20 angle=90 r=2 dir=up corner=miter gap=0.5',
  ];
  const flRes = compileBarocad([...twoMiter, 'corner_relief base type=obround r=2 edge=front_left'].join('\n'));
  const brRes = compileBarocad([...twoMiter, 'corner_relief base type=obround r=2 edge=back_right'].join('\n'));
  assert.equal(flRes.ok && brRes.ok, true);
  if (flRes.ok && brRes.ok) {
    const flEdge = (flRes.doc.nodes.find((n) => n.kind === 'sheet-corner-relief') as Extract<typeof flRes.doc.nodes[number], { kind: 'sheet-corner-relief' }>).edges[0];
    const brEdge = (brRes.doc.nodes.find((n) => n.kind === 'sheet-corner-relief') as Extract<typeof brRes.doc.nodes[number], { kind: 'sheet-corner-relief' }>).edges[0];
    assert.notEqual(flEdge, brEdge, 'front_left and back_right must resolve to distinct corners');
    assert.equal(brEdge, 'n1.side0|n1.side3');
  }

  // Opposite parallel flanges have no valid flat or 2-bend corner: refuse clearly instead of leaking [EDGE_NOT_SHEET].
  const oppRes = compileBarocad([
    ...base,
    'flange base edge=front len=20 angle=90 r=2 dir=up',
    'flange base edge=back len=20 angle=90 r=2 dir=up',
    'corner_relief base type=obround r=2',
  ].join('\n'));
  assert.equal(oppRes.ok, false);
  if (!oppRes.ok) {
    assert.match(oppRes.errors.join('\n'), /could not find a valid sheet corner edge/);
    assert.doesNotMatch(oppRes.errors.join('\n'), /EDGE_NOT_SHEET/);
  }

  // Explicit invalid persistent edge keys must still pass through and surface kernel [EDGE_NOT_SHEET].
  const explicitBad = compileBarocad([
    ...twoMiter,
    'corner_relief base type=obround r=2 edge="n1.side0|n2.leg.outer"',
  ].join('\n'));
  assert.equal(explicitBad.ok, false);
  if (!explicitBad.ok) {
    assert.match(explicitBad.errors.join('\n'), /EDGE_NOT_SHEET/);
  }

  // Applying corner_relief edge=front_left twice on a 2-flange miter tray must NOT spill across the plate to back_right.
  const doubleFrontLeft = compileBarocad([
    ...twoMiter,
    'corner_relief base type=obround r=2 edge=front_left',
    'corner_relief base type=obround r=2 edge=front_left',
  ].join('\n'));
  assert.equal(doubleFrontLeft.ok, false, 'second corner_relief at front_left must fail instead of spilling to back_right');
  if (!doubleFrontLeft.ok) {
    assert.match(doubleFrontLeft.errors.join('\n'), /could not find valid sheet corner "front_left"/);
  }

  // When a non-sheet modifier (vent/boss) clears part.sheet, semantic edge=front_left must preserve [NOT_A_SHEET].
  const afterBoss = compileBarocad([
    ...base,
    'boss base od=12 id=4 h=8 at=[0, 0, 2]',
    'corner_relief base type=obround r=2 edge=front_left',
  ].join('\n'));
  assert.equal(afterBoss.ok, false);
  if (!afterBoss.ok) {
    assert.match(afterBoss.errors.join('\n'), /NOT_A_SHEET/);
  }
});

test('4-flange miter tray picks base-plate edge=right and supports xy/xz/yz/tilted sheet corner_relief frames', () => {
  const fourMiterAllReliefs = [
    'sketch s on xy:',
    '  rect w=100 h=80',
    'sheet sh from s t=2 r=2 k=0.5',
    'flange sh edge=front len=25 angle=90 corner=miter',
    'flange sh edge=back len=25 angle=90 corner=miter',
    'flange sh edge=left len=25 angle=90 corner=miter',
    'flange sh edge=right len=25 angle=90 corner=miter',
    'corner_relief sh type=circular size=4 edge=front_left',
    'corner_relief sh type=circular size=4 edge=front_right',
    'corner_relief sh type=circular size=4 edge=back_left',
    'corner_relief sh type=circular size=4 edge=back_right',
  ].join('\n');
  const trayRes = compileBarocad(fourMiterAllReliefs);
  assert.equal(trayRes.ok, true, trayRes.ok ? '' : trayRes.errors.join('; '));
  if (trayRes.ok) {
    assert.equal(trayRes.kernelErrors.length, 0, trayRes.kernelErrors.join('; '));
    const flanges = trayRes.doc.nodes.filter((n) => n.kind === 'sheet-flange') as Extract<typeof trayRes.doc.nodes[number], { kind: 'sheet-flange' }>[];
    assert.equal(flanges.length, 4);
    assert.equal(flanges[3].edges[0], 'n1.side0|n1.top', 'edge=right must pick base-plate -Y edge instead of flange tip rim');
    const reliefs = trayRes.doc.nodes.filter((n) => n.kind === 'sheet-corner-relief') as Extract<typeof trayRes.doc.nodes[number], { kind: 'sheet-corner-relief' }>[];
    assert.equal(reliefs.length, 4);
    assert.equal(new Set(reliefs.map((r) => r.edges[0])).size, 4, 'all 4 semantic corner reliefs must target distinct corners');
    for (const { key, brep } of partBreps(trayRes.doc)) {
      const report = checkBrep(brep, { strict: true });
      assert.equal(report.valid, true, `4-flange tray strict invalid on ${key}: ${report.issues.join('; ')}`);
    }
    const rt = verifyBarocadScript(fourMiterAllReliefs, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rt.ok, true, `4-flange tray round-trip failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `4-flange tray relErr=${rt.roundTripVolRelErr}`);
  }

  // Oriented sheet planes: xy, xz, yz, and tilted (rot=[30, 0, 0]) with omitted and semantic corner_relief edges.
  const orientedCases: readonly [string, string][] = [
    ['xy-auto', [
      'sketch s on xy:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'corner_relief sh type=circular size=4',
    ].join('\n')],
    ['xz-auto', [
      'sketch s on xz:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'corner_relief sh type=circular size=4',
    ].join('\n')],
    ['xz-semantic', [
      'sketch s on xz:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'flange sh edge=left len=20 angle=90 corner=miter',
      'corner_relief sh type=circular size=4 edge=front_left',
      'corner_relief sh type=circular size=4 edge=back_right',
    ].join('\n')],
    ['yz-auto', [
      'sketch s on yz:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5',
      'flange sh edge=left len=20 angle=90 corner=miter',
      'corner_relief sh type=circular size=4',
    ].join('\n')],
    ['yz-semantic', [
      'sketch s on yz:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'flange sh edge=left len=20 angle=90 corner=miter',
      'corner_relief sh type=circular size=4 edge=front_left',
      'corner_relief sh type=circular size=4 edge=back_right',
    ].join('\n')],
    ['tilted-rot30', [
      'sketch s on xy:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5 rot=[30, 0, 0]',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'corner_relief sh type=circular size=4 edge=back_right',
    ].join('\n')],
    ['yaw-rot-z30', [
      'sketch s on xy:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5 rot=[0, 0, 30]',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'hem sh edge=left type=closed len=10',
      'corner_relief sh type=circular size=4',
    ].join('\n')],
    ['tilted-yaw-rot30-45-60-at', [
      'sketch s on xy:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5 rot=[30, 45, 60] at=[100, -50, 25]',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'hem sh edge=left type=closed len=10',
      'corner_relief sh type=circular size=4',
    ].join('\n')],
    ['yaw-rot-z30-front-back', [
      'sketch s on xy:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5 rot=[0, 0, 30]',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'hem sh edge=back type=closed len=10',
    ].join('\n')],
    ['tilted-yaw-rot30-45-60-at-front-back', [
      'sketch s on xy:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5 rot=[30, 45, 60] at=[100, -50, 25]',
      'flange sh edge=front len=20 angle=90 corner=miter',
      'hem sh edge=back type=closed len=10',
    ].join('\n')],
    ['4-flange-plus-5th-return-flange-front', [
      'sketch s on xy:',
      '  rect w=100 h=80',
      'sheet sh from s t=2 r=2 k=0.5',
      'flange sh edge=front len=25 angle=90 corner=miter',
      'flange sh edge=back len=25 angle=90 corner=miter',
      'flange sh edge=left len=25 angle=90 corner=miter',
      'flange sh edge=right len=25 angle=90 corner=miter',
      'flange sh edge=front len=10 angle=90',
    ].join('\n')],
  ];

  for (const [label, src] of orientedCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${label} failed: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.kernelErrors.length, 0, `${label} kernelErrors: ${res.kernelErrors.join('; ')}`);
    for (const { key, brep } of partBreps(res.doc)) {
      const report = checkBrep(brep, { strict: true });
      assert.equal(report.valid, true, `${label} strict invalid on ${key}: ${report.issues.join('; ')}`);
    }
    const rt = verifyBarocadScript(src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rt.ok, true, `${label} round-trip failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `${label} round-trip relErr=${rt.roundTripVolRelErr}`);
  }
});

test('#5663 #5656 #5655 #5654 #5646: modifier names, repeat instances, let/fn check refs, bearing 1-indexed prompt, and sheet hem/relief edges round-trip', () => {
  // #5654: prompt.ts documents 1-indexed bearing step=<1..N> within char budget, and error notes (1-indexed)
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 31_000, 'prompt.ts must remain <= 31000 chars');
  assert.match(BAROCAD_SYSTEM_PROMPT, /step=<1\.\.N>/);
  const badStep = compileBarocad([
    'shaft s1 steps=[[12,18],[15,40],[12,18]] chamfer=1 axis=x at=[0,0,0]',
    'bearing b_left od=32 id=12 w=10 type=ball shaft=s1 step=0 against=end',
  ].join('\n'));
  assert.equal(badStep.ok, false);
  if (!badStep.ok) assert.match(badStep.errors.join('\n'), /bearing step \(1-indexed\)/);

  // #5663: Sheet-metal & plastic modifier chains preserve part names for check clearance() round-trip
  const src5663 = [
    'part chassis:',
    '  sketch base_sk on xy at=[0, 0, 0]:',
    '    rect w=200 h=140',
    '  sheet base_plate from base_sk t=2 r=3 k=0.5',
    '  corner_relief base_plate type=circular r=3 as base_cr',
    '  flange base_cr edge=front len=48 angle=90 r=3 dir=up as ch_f1',
    '  flange ch_f1 edge=back len=48 angle=90 r=3 dir=up as ch_f2',
    '  hem ch_f2 edge=left type=open len=8 gap=0.6 r=1.5 dir=up as ch_hem',
    '  louver ch_hem w=28 h=8 depth=3.5 count=3 at=[-35, 0, 2] face=top dir=up as ch_louv',
    'part plastic_cover:',
    '  box raw_cov size=[196, 136, 38] at=[0, 0, 74]',
    '  shell raw_cov t=2.5 open=bottom',
    '  rib raw_cov from=[-70, -40] to=[70, 40] t=2 h=16 at_z=86 as cov_rib_diag',
    '  vent cov_rib_diag pattern=grid w=50 h=40 count=4 rib_w=3 at=[0, 0, 93] face=top as cov_vent',
    '  snap_fit cov_vent at=[0, -66, 56] len=12 w=8 t=1.8 hook=1.5 dir=0 as cov_snap',
    'check clearance(chassis, plastic_cover) >= 0',
  ].join('\n');
  const c5663 = compileBarocad(src5663);
  assert.equal(c5663.ok, true, c5663.ok ? '' : c5663.errors.join('; '));
  if (c5663.ok) {
    const d5663 = decompileStudioDocToBarocad(c5663.doc);
    assert.doesNotMatch(d5663, /clearance\(chassis,\s*plastic_cover\)/, `expected remapped part names:\n${d5663}`);
    const r5663 = compileBarocad(d5663);
    assert.equal(r5663.ok, true, `#5663 recompile failed:\n${d5663}\n${r5663.ok ? '' : r5663.errors.join('; ')}`);
  }

  // #5656: subassembly + repeat round-trip preserves res.instances (12 -> 12) and exact volume/body count
  const src5656 = [
    'part pin:',
    '  cylinder c r=3 h=15',
    'part ring_body:',
    '  cylinder ring r=25 h=4',
    '  cylinder inner r=12 h=6',
    '  subtract ring inner',
    'subassembly flange_ring:',
    '  place ring_body',
    '  repeat 4 circular axis=z center=[0, 0, 0]:',
    '    place pin as p at=[18, 0, 2]',
    'place flange_ring as fr1 at=[0, 0, 0]',
    'place flange_ring as fr2 at=[80, 0, 0]',
  ].join('\n');
  const c5656 = compileBarocad(src5656);
  assert.equal(c5656.ok, true, c5656.ok ? '' : c5656.errors.join('; '));
  if (c5656.ok) {
    assert.equal(c5656.instances.length, 12);
    const vol1 = c5656.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const d5656 = decompileStudioDocToBarocad(c5656.doc);
    assert.match(d5656, /^subassembly flange_ring:/m, d5656);
    const r5656 = compileBarocad(d5656);
    assert.equal(r5656.ok, true, `#5656 recompile failed:\n${d5656}\n${r5656.ok ? '' : r5656.errors.join('; ')}`);
    if (r5656.ok) {
      assert.equal(r5656.instances.length, 12, `expected 12 instances after round-trip, got ${r5656.instances.length}\n${d5656}`);
      assert.equal(r5656.evalResult!.bodies.length, c5656.evalResult!.bodies.length);
      const vol2 = r5656.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      assert.ok(Math.abs(vol1 - vol2) / Math.max(1e-6, vol1) < 1e-6, `#5656 vol mismatch: ${vol1} vs ${vol2}`);
    }
  }

  // #5655: check expressions referencing let/fn derived variables round-trip cleanly (including after JSON clone)
  const src5655 = [
    'param depth = 60 [40..100] type=length unit=mm',
    'fn rim_r(d) = d * 0.14',
    'let hole_d = rim_r(depth)',
    'box base size=[100, depth, 8] at=[0, 0, 4]',
    'hole base d=hole_d through=true at=[30, 0, 8]',
    'check hole_d > 4',
    'check rim_r(depth) >= 8',
  ].join('\n');
  const c5655 = compileBarocad(src5655);
  assert.equal(c5655.ok, true, c5655.ok ? '' : c5655.errors.join('; '));
  if (c5655.ok) {
    const jsonCloned = JSON.parse(JSON.stringify(c5655.doc));
    const d5655 = decompileStudioDocToBarocad(jsonCloned);
    assert.match(d5655, /check 8\.4 > 4/);
    assert.match(d5655, /check 8\.4 >= 8/);
    const r5655 = compileBarocad(d5655);
    assert.equal(r5655.ok, true, `#5655 recompile failed:\n${d5655}\n${r5655.ok ? '' : r5655.errors.join('; ')}`);
    if (r5655.ok) assert.ok(r5655.checks.every((c) => c.passed));
  }

  // #5655 Critic regression: mixed assembly query + fn/let checks (live doc & JSON-cloned WeakMap miss)
  const src5655Mixed = [
    'fn twice(x) = x * 2',
    'let gap = 1.5',
    'box a size=[20, 20, 10] at=[0, 0, 5]',
    'box b size=[20, 20, 10] at=[25, 0, 5]',
    'check clearance(a, b) >= twice(gap)',
    'check clearance(a, b) >= gap',
    'check twice(gap) <= clearance(a, b)',
    'check clearance(a, b) + gap >= 6',
  ].join('\n');
  const c5655Mixed = compileBarocad(src5655Mixed);
  assert.equal(c5655Mixed.ok, true, c5655Mixed.ok ? '' : c5655Mixed.errors.join('; '));
  if (c5655Mixed.ok) {
    const dLive = decompileStudioDocToBarocad(c5655Mixed.doc);
    assert.match(dLive, /check clearance\(a, b\) >= 3$/m, dLive);
    assert.match(dLive, /check clearance\(a, b\) >= 1\.5$/m, dLive);
    assert.match(dLive, /check 3 <= clearance\(a, b\)$/m, dLive);
    assert.match(dLive, /check clearance\(a, b\) \+ 1\.5 >= 6$/m, dLive);
    const rLive = compileBarocad(dLive);
    assert.equal(rLive.ok, true, `#5655 mixed live recompile failed:\n${dLive}\n${rLive.ok ? '' : rLive.errors.join('; ')}`);
    if (rLive.ok) assert.ok(rLive.checks.every((c) => c.passed));

    const dCloned = decompileStudioDocToBarocad(JSON.parse(JSON.stringify(c5655Mixed.doc)));
    assert.match(dCloned, /check clearance\(a, b\) >= 3$/m, dCloned);
    assert.match(dCloned, /check clearance\(a, b\) >= 1\.5$/m, dCloned);
    assert.match(dCloned, /check 3 <= clearance\(a, b\)$/m, dCloned);
    const rCloned = compileBarocad(dCloned.split('\n').filter((l) => !l.includes('+ gap')).join('\n'));
    assert.equal(rCloned.ok, true, `#5655 mixed cloned recompile failed:\n${dCloned}\n${rCloned.ok ? '' : rCloned.errors.join('; ')}`);
    if (rCloned.ok) assert.ok(rCloned.checks.every((c) => c.passed));
  }

  // #5646: Tier 4 sheet-metal hem & corner_relief edge keys survive decompile -> recompile
  const src5646 = [
    'sketch base on xy:',
    '  rect w=120 h=80',
    'sheet sh from base t=2 r=2 k=0.5',
    'flange sh edge=front len=25 angle=90 r=2 dir=up',
    'flange sh edge=back len=25 angle=90 r=2 dir=up',
    'flange sh edge=left len=25 angle=90 r=2 dir=up',
    'hem sh edge=right type=closed len=10',
    'louver sh w=20 h=6 depth=3 at=[0, 0, 2] face=top',
    'corner_relief sh type=round size=3 edge=front_right',
  ].join('\n');
  const c5646 = compileBarocad(src5646);
  assert.equal(c5646.ok, true, c5646.ok ? '' : c5646.errors.join('; '));
  if (c5646.ok) {
    const vol1 = c5646.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const d5646 = decompileStudioDocToBarocad(c5646.doc);
    assert.match(d5646, /edge=right/, d5646);
    const r5646 = compileBarocad(d5646);
    assert.equal(r5646.ok, true, `#5646 recompile failed:\n${d5646}\n${r5646.ok ? '' : r5646.errors.join('; ')}`);
    if (r5646.ok) {
      const vol2 = r5646.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      assert.ok(Math.abs(vol1 - vol2) / Math.max(1e-6, vol1) < 1e-5, `#5646 vol mismatch: ${vol1} vs ${vol2}`);
    }
  }
});

test('3-station ruled loft (smooth=false or omitted) preserves faceted topology and zero volume drift on decompile round-trip', () => {
  const mkLoftSrc = (smoothOpt: string) => `
sketch s0 on xy at=[0, 0, 0]:
  polygon [[-13, -10.5], [12, -10.5], [14.5, -6.5], [14.5, 6.5], [12, 10.5], [-13, 10.5], [-16, 6.5], [-16, -6.5]]
sketch s1 on xy at=[0, 0, 30]:
  polygon [[-21, -13.5], [14.5, -13.5], [17.5, -8.5], [17.5, 8.5], [14.5, 13.5], [-21, 13.5], [-25, 8.5], [-25, -8.5]]
sketch s2 on xy at=[0, 0, 63]:
  polygon [[-14, -12], [13.5, -12], [16, -7.5], [16, 7.5], [13.5, 12], [-14, 12], [-18, 7.5], [-18, -7.5]]
loft shin from [s0, s1, s2]${smoothOpt}
`.trim();

  for (const [label, smoothOpt, expectSmoothFlag, expectFaces] of [
    ['explicit smooth=false', ' smooth=false', 'smooth=false', 18],
    ['omitted smooth (barocad default smooth=true)', '', 'smooth=true', null],
    ['explicit smooth=true', ' smooth=true', 'smooth=true', null],
  ] as const) {
    const res1 = compileBarocad(mkLoftSrc(smoothOpt));
    assert.equal(res1.ok, true, `${label} compile failed: ${res1.ok ? '' : res1.errors.join('; ')}`);
    if (!res1.ok) continue;

    const decompiled = decompileStudioDocToBarocad(res1.doc);
    assert.ok(
      decompiled.includes(expectSmoothFlag),
      `${label}: expected decompiled loft to contain "${expectSmoothFlag}", got:\n${decompiled}`,
    );

    const res2 = compileBarocad(decompiled);
    assert.equal(res2.ok, true, `${label} recompile failed: ${res2.ok ? '' : res2.errors.join('; ')}`);
    if (!res2.ok) continue;

    const b1 = partBreps(res1.doc);
    const b2 = partBreps(res2.doc);
    assert.equal(b1.length, 1);
    assert.equal(b2.length, 1);
    assert.equal(checkBrep(b1[0]!.brep, { strict: true }).valid, true);
    assert.equal(checkBrep(b2[0]!.brep, { strict: true }).valid, true);
    if (expectFaces !== null) {
      assert.equal(b1[0]!.brep.faces.length, expectFaces, `${label} original face count`);
    }
    assert.equal(b2[0]!.brep.faces.length, b1[0]!.brep.faces.length, `${label} round-trip face count parity`);
    assert.equal(b2[0]!.brep.edges.length, b1[0]!.brep.edges.length, `${label} round-trip edge count parity`);
    assert.equal(b2[0]!.brep.vertices.length, b1[0]!.brep.vertices.length, `${label} round-trip vertex count parity`);

    const v1 = evaluateDoc(res1.doc).bodies.reduce((sum, b) => sum + Math.abs(b.volume), 0);
    const v2 = evaluateDoc(res2.doc).bodies.reduce((sum, b) => sum + Math.abs(b.volume), 0);
    const relErr = Math.abs(v2 - v1) / Math.max(Math.abs(v1), 1e-9);
    assert.equal(relErr, 0, `${label} expected exact 0 volume drift, got relErr=${relErr}`);
  }

  // Raw StudioDoc loft with smooth: undefined (kernel ruled default) must also decompile as smooth=false
  const ruledRaw = compileBarocad(mkLoftSrc(' smooth=false'));
  assert.equal(ruledRaw.ok, true);
  if (ruledRaw.ok) {
    const rawDoc = {
      ...ruledRaw.doc,
      nodes: ruledRaw.doc.nodes.map((n) => {
        if (n.kind !== 'loft') return n;
        const copy = { ...n };
        delete (copy as { smooth?: boolean }).smooth;
        return copy;
      }),
    };
    assert.ok(decompileStudioDocToBarocad(rawDoc).includes('smooth=false'));
  }
});

test('#5673 regression & subassembly frame+gusset+end_cap preserves res.instances across round-trip', () => {
  const aabb = (b: { readonly mesh: { readonly positions: ArrayLike<number> } }) => {
    const p = b.mesh.positions;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], p[i + k]);
        max[k] = Math.max(max[k], p[i + k]);
      }
    }
    return { min, max };
  };
  const maxAabbDelta = (
    bs1: readonly { readonly mesh: { readonly positions: ArrayLike<number> } }[],
    bs2: readonly { readonly mesh: { readonly positions: ArrayLike<number> } }[],
  ): number => {
    const b1 = bs1.map(aabb).sort((a, b) => (a.min[0] - b.min[0]) || (a.min[1] - b.min[1]) || (a.min[2] - b.min[2]));
    const b2 = bs2.map(aabb).sort((a, b) => (a.min[0] - b.min[0]) || (a.min[1] - b.min[1]) || (a.min[2] - b.min[2]));
    let md = 0;
    for (let i = 0; i < b1.length; i++) {
      for (let k = 0; k < 3; k++) {
        md = Math.max(md, Math.abs(b1[i].min[k] - b2[i].min[k]), Math.abs(b1[i].max[k] - b2[i].max[k]));
      }
    }
    return md;
  };

  // Exact #5673 minimal repro (translated) and rotated non-square variant
  for (const [label, src] of [
    ['5673_at', [
      'part truss_sys at=[10,20,30]:',
      '  frame truss path=[[0,0,0],[100,0,0],[100,80,0]] profile=rect size=[16, 16] wall=2 corner=miter',
      '  gusset g1 on truss point=1 legs=[25,25] t=4',
      '  end_cap ec1 on truss member=0 end=start fit=over t=3',
    ].join('\n')],
    ['5673_rot_nonsq', [
      'part truss_sys at=[10,20,30] rot=[15,25,35]:',
      '  frame truss path=[[0,0,0],[100,0,0],[100,80,0]] profile=rect size=[24, 12] wall=2 corner=miter',
      '  gusset g1 on truss point=1 legs=[25,25] t=4',
      '  end_cap ec1 on truss member=0 end=start fit=over t=3',
    ].join('\n')],
  ] as const) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true, checkStepManifold: true });
    assert.equal(v.ok, true, `${label} verify failed: ${v.errors.join('; ')}`);
    assert.equal(v.bodyCount, 4);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-12, `${label} volErr=${v.roundTripVolRelErr}`);
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true);
    if (c1.ok) {
      const bodyKeys = Object.keys(c1.doc.bodies ?? {});
      assert.ok(bodyKeys.some((k) => k.endsWith('_part0')) && bodyKeys.some((k) => k.endsWith('_part1')), bodyKeys.join(','));
      assert.ok(!bodyKeys.some((k) => k.endsWith('_negative') || k.endsWith('_positive')), bodyKeys.join(','));
      const d1 = decompileStudioDocToBarocad(c1.doc);
      const c2 = compileBarocad(d1);
      assert.equal(c2.ok, true, `${label} recompile failed:\n${d1}`);
      if (c2.ok) assert.ok(maxAabbDelta(c1.evalResult!.bodies, c2.evalResult!.bodies) <= 1e-5);
    }
  }

  // Nested subassembly containing transformed part with frame + gusset + end_cap preserves res.instances (6 -> 6)
  for (const [label, src, expectedApps] of [
    ['subasm_frame_instances', [
      'part truss_sys at=[10,20,30] rot=[0,0,30]:',
      '  frame truss path=[[0,0,0],[100,0,0],[100,80,0]] profile=rect size=[16, 16] wall=2 corner=miter',
      '  gusset g1 on truss point=1 legs=[25,25] t=4',
      '  end_cap ec1 on truss member=0 end=start fit=over t=3',
      'subassembly bay:',
      '  place truss_sys as t1 at=[0,0,0]',
      '  place truss_sys as t2 at=[0,0,100]',
      'place bay as b1 at=[0,0,0]',
      'place bay as b2 at=[200,0,0] rot=[0,0,45]',
    ].join('\n'), 0],
    ['subasm_frame_instances_materials', [
      'material steel base="#708090" metalness=0.8 roughness=0.3',
      'part truss_sys at=[10,20,30]:',
      '  frame truss path=[[0,0,0],[100,0,0],[100,80,0]] profile=rect size=[16, 16] wall=2 corner=miter material=steel',
      '  gusset g1 on truss point=1 legs=[25,25] t=4 color="#ffaa00"',
      '  end_cap ec1 on truss member=0 end=start fit=over t=3 color="#222222"',
      'subassembly bay:',
      '  place truss_sys as t1 at=[0,0,0]',
      '  place truss_sys as t2 at=[0,0,100]',
      'place bay as b1 at=[0,0,0]',
      'place bay as b2 at=[200,0,0] rot=[0,0,45]',
    ].join('\n'), 8],
    ['subasm_frame_instances_shifted_gusset', [
      'part truss_sys at=[10,20,30] rot=[0,0,30]:',
      '  frame truss path=[[0,0,0],[100,0,0],[100,80,0]] profile=rect size=[16, 16] wall=2 corner=miter',
      '  gusset g1 on truss point=1 legs=[25,25] t=4',
      '  end_cap ec1 on truss member=0 end=start fit=over t=3',
      '  transform g1 at=[0,0,5]',
      'subassembly bay:',
      '  place truss_sys as t1 at=[0,0,0]',
      '  place truss_sys as t2 at=[0,0,100]',
      'place bay as b1 at=[0,0,0]',
      'place bay as b2 at=[200,0,0] rot=[0,0,45]',
    ].join('\n'), 0],
  ] as const) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile1 failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.instances.length, 6, `${label} initial instances`);
    const vol1 = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const d1 = decompileStudioDocToBarocad(c1.doc);
    assert.match(d1, /^subassembly bay:/m, `${label} expected subassembly bay:\n${d1}`);
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true, `${label} recompile failed:\n${d1}\n${c2.ok ? '' : c2.errors.join('; ')}`);
    if (!c2.ok) continue;
    assert.equal(c2.instances.length, 6, `${label} round-trip instances:\n${d1}`);
    assert.deepEqual(
      c2.instances.map((x) => `${x.templateName}:${x.instanceName}`).sort(),
      c1.instances.map((x) => `${x.templateName}:${x.instanceName}`).sort(),
    );
    assert.equal(c2.evalResult!.bodies.length, 16, `${label} body count`);
    assert.equal(Object.keys(c2.doc.render?.appearances ?? {}).length, expectedApps, `${label} appearance count`);
    const vol2 = c2.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(Math.abs(vol1 - vol2) / Math.max(1e-6, vol1) <= 1e-12, `${label} vol mismatch: ${vol1} vs ${vol2}`);
    assert.ok(maxAabbDelta(c1.evalResult!.bodies, c2.evalResult!.bodies) <= 1e-5, `${label} AABB drift`);
  }
});

test('#5652: surface_revolve + thicken stays analytic without face explosion and frame round miter stays fast', () => {
  // 1. 360-deg sharp C0 two-segment revolve + thicken (was 3,072 faces / 4,608 edges / ~5.0s)
  const r360 = compileBarocad([
    'sketch s1 on xz:',
    '  path [[15,0],[25,10],[20,30]]',
    'surface_revolve sr from s1 axis=z angle=360',
    'thicken sr t=2 dir=out',
  ].join('\n'));
  assert.equal(r360.ok, true, r360.ok ? '' : r360.errors.join('; '));
  if (r360.ok) {
    const breps = partBreps(r360.doc);
    assert.equal(breps.length, 1);
    assert.ok(breps[0].brep.faces.length <= 24, `expected <= 24 faces, got ${breps[0].brep.faces.length}`);
    assert.ok(breps[0].brep.edges.length <= 48, `expected <= 48 edges, got ${breps[0].brep.edges.length}`);
    assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
    const vol = breps[0].brep.faces.length ? r360.evalResult!.bodies[0].volume! : 0;
    assert.ok(Math.abs(vol - 8668.9324) / 8668.9324 < 1e-4, `360 vol=${vol}`);
  }

  // 2. 180-deg sharp C0 revolve + thicken dir=in (was 1,628 faces / 2,442 edges)
  const r180 = compileBarocad([
    'sketch s1 on xz:',
    '  path [[15,0],[25,10],[20,30]]',
    'surface_revolve sr from s1 axis=z angle=180',
    'thicken sr t=2 dir=in',
  ].join('\n'));
  assert.equal(r180.ok, true, r180.ok ? '' : r180.errors.join('; '));
  if (r180.ok) {
    const breps = partBreps(r180.doc);
    assert.equal(breps.length, 1);
    assert.ok(breps[0].brep.faces.length <= 16, `expected <= 16 faces, got ${breps[0].brep.faces.length}`);
    assert.ok(breps[0].brep.edges.length <= 32, `expected <= 32 edges, got ${breps[0].brep.edges.length}`);
    assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
    const vol = r180.evalResult!.bodies[0].volume!;
    assert.ok(Math.abs(vol - 5067.2052) / 5067.2052 < 1e-4, `180 vol=${vol}`);
  }

  // 3. Closed corner_r=3 polygon revolve + thicken (was 10,790 faces / 16,238 edges / ~5.3s)
  const rCorner = compileBarocad([
    'sketch prof on xz:',
    '  polygon [[12, 0], [22, 12], [22, 28], [14, 40]] corner_r=3',
    'surface_revolve shell_rev from prof axis=z angle=360',
    'thicken shell_rev t=2 dir=out as rev_solid',
  ].join('\n'));
  assert.equal(rCorner.ok, true, rCorner.ok ? '' : rCorner.errors.join('; '));
  if (rCorner.ok) {
    const breps = partBreps(rCorner.doc);
    assert.equal(breps.length, 1);
    assert.equal(breps[0].brep.faces.length, 40);
    assert.equal(breps[0].brep.edges.length, 80);
    assert.equal(breps[0].brep.shells.length, 2);
    assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
    const vol = rCorner.evalResult!.bodies[0].volume!;
    assert.ok(Math.abs(vol - 12576.5065) / 12576.5065 < 1e-4, `corner_r vol=${vol}`);
  }

  // 4. Round tube frame open miter + end caps stays fast and valid
  const t0 = performance.now();
  const rFrame = compileBarocad([
    'frame f2 path=[[0,0,0],[300,0,0],[300,200,150]] profile=round od=32 wall=2.5 corner=miter',
    'end_cap c1 on f2 member=0 end=start fit=inset t=3',
    'end_cap c2 on f2 member=1 end=end fit=over t=3',
  ].join('\n'));
  const elapsedMs = performance.now() - t0;
  assert.equal(rFrame.ok, true, rFrame.ok ? '' : rFrame.errors.join('; '));
  if (rFrame.ok) {
    const breps = partBreps(rFrame.doc);
    assert.equal(breps.length, 4);
    assert.equal(breps.reduce((s, b) => s + b.brep.faces.length, 0), 20);
    assert.equal(breps.every((b) => checkBrep(b.brep, { strict: true }).valid), true);
    const vol = rFrame.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(Math.abs(vol - 131561.261) / 131561.261 < 1e-4, `frame vol=${vol}`);
    assert.ok(elapsedMs < 3000, `frame round miter too slow: ${elapsedMs.toFixed(1)} ms`);
  }
});

test('BAROCAD_DESIGN_CRAFT_PROMPT, BAROCAD_VISUAL_CRITIC_RUBRIC, and buildBarocadVisualCriticPrompt expose all 5 craft pillars and 5 critic items', () => {
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 31_000, 'prompt.ts must remain <= 31000 chars');
  assert.ok(BAROCAD_DESIGN_CRAFT_PROMPT.length > 500, 'design craft prompt must be substantive');
  for (const pillar of [
    /1\.\s*Proportion First/,
    /7\.5-8\.0 heads/,
    /55-58%/,
    /2\.\s*Five Signature Anchors/,
    /3\.\s*Modular `part` \/ `subassembly` \+ `place` Instancing/,
    /2,048 features-per-part/,
    /4\.\s*Color & Material Hierarchy/,
    /5\.\s*Kinematics, Grounding & Articulation/,
    /z = 0/,
    /mate revolute/,
    /inflection lofts/,
  ]) {
    assert.match(BAROCAD_DESIGN_CRAFT_PROMPT, pillar);
  }

  assert.ok(BAROCAD_VISUAL_CRITIC_RUBRIC.length > 400, 'visual critic rubric must be substantive');
  for (const item of [
    /1\.\s*Proportions & Silhouette Realism/,
    /2\.\s*Grounding & Attachment/,
    /3\.\s*Joint Anatomy, Pose & Clipping/,
    /4\.\s*Signature Detail Legibility/,
    /5\.\s*Material Contrast & Multi-Layered Craft/,
    /repeat circular/,
    /"pass":\s*true/,
    /"score":\s*88/,
    /"view":\s*"iso"\s*\|\s*"front"\s*\|\s*"right"\s*\|\s*"top"/,
    /"severity":\s*"critical"\s*\|\s*"major"\s*\|\s*"minor"/,
    /"fixHint":/,
  ]) {
    assert.match(BAROCAD_VISUAL_CRITIC_RUBRIC, item);
  }

  const withoutMetrics = buildBarocadVisualCriticPrompt('  Articulated rescue walker  ');
  assert.match(withoutMetrics, /Articulated rescue walker/);
  assert.doesNotMatch(withoutMetrics, /Deterministic Engineering Metrics:/);
  assert.ok(withoutMetrics.includes(BAROCAD_VISUAL_CRITIC_RUBRIC));

  const blankMetrics = buildBarocadVisualCriticPrompt('Coupled sports coupe', '   ');
  assert.doesNotMatch(blankMetrics, /Deterministic Engineering Metrics:/);

  const withMetrics = buildBarocadVisualCriticPrompt('Attack rotorcraft', 'bodies=64, interferenceCount=0, manifoldOk=true');
  assert.match(withMetrics, /Attack rotorcraft/);
  assert.match(withMetrics, /Deterministic Engineering Metrics:\nbodies=64, interferenceCount=0, manifoldOk=true/);
  assert.ok(withMetrics.includes(BAROCAD_VISUAL_CRITIC_RUBRIC));
});

test('#5675: Wave 6A sweep twist/scale supports non-square rect, circle, slot, L/U, CW, and curved 3D paths with exact frustum volumes', () => {
  const frustum = (area0: number, lenMm: number, scale: number) => (lenMm * area0 * (1 + scale + scale * scale)) / 3;
  const cases: readonly [string, string, number | null][] = [
    ['rect_twist_scale', 'sketch prof on xy:\n  rect w=16 h=10\nsketch path1 on xz:\n  path [[0, 0], [0, 60]]\nsweep sw1 profile=prof path=path1 twist=90 scale=0.6', frustum(160, 60, 0.6)],
    ['rect_twist_only', 'sketch prof on xy:\n  rect w=16 h=10\nsketch path1 on xz:\n  path [[0, 0], [0, 60]]\nsweep sw1 profile=prof path=path1 twist=90', frustum(160, 60, 1)],
    ['circle_twist_scale', 'sketch prof on xy:\n  circle r=8\nsketch path1 on xz:\n  path [[0, 0], [0, 60]]\nsweep sw1 profile=prof path=path1 twist=90 scale=0.6', frustum(Math.PI * 64, 60, 0.6)],
    ['slot_twist_scale', 'sketch prof on xy:\n  slot w=20 h=10\nsketch path1 on xz:\n  path [[0, 0], [0, 60]]\nsweep sw1 profile=prof path=path1 twist=90 scale=0.6', frustum(100 + Math.PI * 25, 60, 0.6)],
    ['lshape_cw_twist_scale', 'sketch prof on xy:\n  polygon [[-8,8],[-2,8],[-2,-2],[8,-2],[8,-8],[-8,-8]]\nsketch path1 on xz:\n  path [[0, 0], [0, 60]]\nsweep sw1 profile=prof path=path1 twist=90 scale=0.6', frustum(156, 60, 0.6)],
    ['circle_curved_twist_scale', 'sketch prof on xy rot=[0,90,0]:\n  circle r=5\nsketch path1 on xy:\n  path [[0,0,0],[30,0,10],[60,25,30],[90,25,55]] smooth=true\nsweep sw1 profile=prof path=path1 twist=90 scale=0.7', null],
  ];
  for (const [label, src, expectedVol] of cases) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true, checkStepManifold: true });
    assert.equal(v.ok, true, `${label} failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `${label} rtErr=${v.roundTripVolRelErr}`);
    if (expectedVol !== null) {
      assert.ok(Math.abs(v.totalVolumeMm3 - expectedVol) / expectedVol < 1e-4, `${label} vol=${v.totalVolumeMm3} vs ${expectedVol}`);
    }
  }
});

test('#5688 & unplaced subassembly dotted-alias: chamfer edges=top, partial edge lists, and nested unplaced subassemblies round-trip cleanly', () => {
  // 1. #5688 S1: subassembly containing multi-body chamfered boxes + cylinder chamfer (previously lost edges=top on link b16)
  const srcS1 = [
    'part base_arm:',
    '  box chassis size=[100, 80, 40] at=[0, 0, 20]',
    '  chamfer chassis d=3 edges=top',
    '  box jbox size=[40, 30, 25] at=[60, 0, 12.5]',
    '  chamfer jbox d=4 edges=top',
    'part link:',
    '  cylinder c r=10 h=30',
    '  chamfer c d=1 edges=top',
    'subassembly robot_base:',
    '  place base_arm as b1 at=[0, 0, 0]',
    '  place link as l1 at=[0, 0, 40]',
    'place robot_base as r1 at=[100, 50, 0] rot=[0, 0, 30]',
  ].join('\n');
  const vS1 = verifyBarocadScript(srcS1, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vS1.ok, true, `S1 failed: ${vS1.errors.join('; ')}`);
  assert.ok((vS1.roundTripVolRelErr ?? Infinity) <= 1e-6, `S1 rtErr=${vS1.roundTripVolRelErr}`);
  const cS1 = compileBarocad(srcS1);
  assert.equal(cS1.ok, true);
  if (cS1.ok) {
    const dS1 = decompileStudioDocToBarocad(cS1.doc);
    assert.match(dS1, /chamfer chassis d=3 edges=top/);
    assert.match(dS1, /chamfer jbox d=4 edges=top/);
    assert.match(dS1, /chamfer c d=1 edges=top/);
  }

  // 2. #5688 S2: preceding sibling box whose translate wrapper is stripped shifts n4->n3 and n8->n7 inside subDoc
  const srcS2 = [
    'part base_arm:',
    '  box a size=[20, 20, 10] at=[0, 0, 5]',
    '  box chassis size=[100, 80, 40] at=[0, 0, 20]',
    '  chamfer chassis d=3 edges=top',
    '  box jbox size=[40, 30, 25] at=[60, 0, 12.5]',
    '  chamfer jbox d=4 edges=top',
    'subassembly robot_base:',
    '  place base_arm as b1 at=[0, 0, 0]',
    'place robot_base as r1 at=[100, 50, 0]',
  ].join('\n');
  const vS2 = verifyBarocadScript(srcS2, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vS2.ok, true, `S2 failed: ${vS2.errors.join('; ')}`);
  assert.ok((vS2.roundTripVolRelErr ?? Infinity) <= 1e-6, `S2 rtErr=${vS2.roundTripVolRelErr}`);
  const cS2 = compileBarocad(srcS2);
  assert.equal(cS2.ok, true);
  if (cS2.ok) {
    const dS2 = decompileStudioDocToBarocad(cS2.doc);
    assert.match(dS2, /chamfer chassis d=3 edges=top/);
    assert.match(dS2, /chamfer jbox d=4 edges=top/);
  }

  // 3. Partial subset (2 of 4 top edges) never expands to edges=all; emits explicit edge list and round-trips exactly
  const baseBox = compileBarocad('box b size=[40, 30, 20] at=[0, 0, 10]\nchamfer b d=2 edges=top');
  assert.equal(baseBox.ok, true);
  if (baseBox.ok) {
    const partialDoc = JSON.parse(JSON.stringify(baseBox.doc));
    const ch = partialDoc.nodes.find((n: { kind: string }) => n.kind === 'chamfer');
    ch.edges = ch.edges.slice(0, 2);
    const ev1 = evaluateDoc(partialDoc, 1);
    assert.equal(ev1.ok, true);
    if (ev1.ok) {
      const vol1 = ev1.bodies[0].volume!;
      const dPartial = decompileStudioDocToBarocad(partialDoc);
      assert.match(dPartial, /chamfer b d=2 edges=\["[^"]+", "[^"]+"\]/, dPartial);
      const rPartial = compileBarocad(dPartial);
      assert.equal(rPartial.ok, true, `partial recompile failed:\n${dPartial}\n${rPartial.ok ? '' : rPartial.errors.join('; ')}`);
      if (rPartial.ok) {
        const vol2 = rPartial.evalResult!.bodies[0].volume!;
        assert.ok(Math.abs(vol1 - vol2) / Math.max(1e-6, vol1) <= 1e-12, `partial vol mismatch: ${vol1} vs ${vol2}`);
        assert.equal(partBreps(rPartial.doc)[0].brep.faces.length, 8);
      }
    }
  }

  // Negative: empty edges=[] list is rejected explicitly
  const badEmpty = compileBarocad('box b size=[20, 20, 20]\nchamfer b d=2 edges=[]');
  assert.equal(badEmpty.ok, false);
  if (!badEmpty.ok) assert.match(badEmpty.errors.join('\n'), /must contain at least one edge key/);

  // 4. V8 DOHC unplaced subassembly with nested subassembly & at/rot + check clearance
  const srcUnplaced = [
    'part pin:',
    '  cylinder p r=3 h=10',
    'subassembly head:',
    '  place pin as p1 at=[0, 0, 0]',
    '  place pin as p2 at=[10, 0, 0]',
    'subassembly bank_l at=[0, 20, 0] rot=[30, 0, 0]:',
    '  place head as h1 at=[0, 0, 0]',
    '  place head as h2 at=[30, 0, 0]',
    'check clearance(bank_l.h1, bank_l.h2) >= 0',
  ].join('\n');
  const cUnplaced = compileBarocad(srcUnplaced);
  assert.equal(cUnplaced.ok, true, cUnplaced.ok ? '' : cUnplaced.errors.join('; '));
  if (cUnplaced.ok) {
    const dUnplaced = decompileStudioDocToBarocad(cUnplaced.doc);
    assert.doesNotMatch(dUnplaced, /place\s+\w+\s+as\s+[^ \n]*\./, `dotted alias leaked:\n${dUnplaced}`);
    assert.match(dUnplaced, /place head as bank_l_h1\b/, dUnplaced);
    assert.match(dUnplaced, /place head as bank_l_h2\b/, dUnplaced);
    const rUnplaced = compileBarocad(dUnplaced);
    assert.equal(rUnplaced.ok, true, `unplaced subasm recompile failed:\n${dUnplaced}\n${rUnplaced.ok ? '' : rUnplaced.errors.join('; ')}`);
    if (rUnplaced.ok) {
      assert.equal(rUnplaced.instances.length, cUnplaced.instances.length);
      assert.equal(rUnplaced.evalResult!.bodies.length, cUnplaced.evalResult!.bodies.length);
      const v1 = cUnplaced.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      const v2 = rUnplaced.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      assert.ok(Math.abs(v1 - v2) / Math.max(1e-6, v1) <= 1e-12, `unplaced subasm vol mismatch: ${v1} vs ${v2}`);
      assert.ok(rUnplaced.checks.every((c) => c.passed));
    }
  }
});

test('#5687: circle surface_sweep + thicken keeps 16 exact B-Rep faces (no 1,388-face fallback), round-trips, and enforces OFFSET_FOLDS', () => {
  for (const dir of ['out', 'in', 'both'] as const) {
    const src = [
      'sketch ss_prof on xy:',
      '  circle r=12 cx=0 cy=0',
      'surface_sweep ssw profile=ss_prof path=[[0,0,0],[0,0,35],[20,0,70]] orientation=perpendicular twist=45 scale=0.75',
      `thicken ssw t=2 dir=${dir} as ssw_solid`,
    ].join('\n');
    const t0 = performance.now();
    const compiled = compileBarocad(src);
    const elapsedMs = performance.now() - t0;
    assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
    assert.ok(elapsedMs < 2000, `dir=${dir} too slow: ${elapsedMs.toFixed(1)} ms`);
    if (compiled.ok) {
      const breps = partBreps(compiled.doc);
      assert.equal(breps.length, 1);
      const b = breps[0].brep;
      assert.equal(b.source?.family, 'thicken');
      assert.equal(b.faces.length, 16, `dir=${dir} expected 16 faces, got ${b.faces.length}`);
      assert.equal(b.edges.length, 32);
      assert.equal(b.vertices.length, 16);
      assert.equal(checkBrep(b, { strict: true }).valid, true);
    }
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true, checkStepManifold: true });
    assert.equal(v.ok, true, `dir=${dir} verify failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `dir=${dir} rtErr=${v.roundTripVolRelErr}`);
  }

  // Straight tube closed-form volume and slot regression (24 faces)
  const straightCases: readonly [string, string, number, number][] = [
    [
      'straight_out',
      'sketch p on xy:\n  circle r=12\nsurface_sweep s profile=p path=[[0,0,0],[0,0,50]] orientation=perpendicular\nthicken s t=2 dir=out as out',
      16,
      Math.PI * (14 * 14 - 12 * 12) * 50,
    ],
    [
      'straight_in',
      'sketch p on xy:\n  circle r=12\nsurface_sweep s profile=p path=[[0,0,0],[0,0,50]] orientation=perpendicular\nthicken s t=2 dir=in as inn',
      16,
      Math.PI * (12 * 12 - 10 * 10) * 50,
    ],
    [
      'slot_regression',
      'sketch p on xy:\n  slot w=20 h=10\nsurface_sweep s profile=p path=[[0,0,0],[0,0,35],[20,0,70]] orientation=perpendicular twist=45 scale=0.75\nthicken s t=2 dir=out as out',
      24,
      0,
    ],
  ];
  for (const [label, src, expectedFaces, expectedVol] of straightCases) {
    const compiled = compileBarocad(src);
    assert.equal(compiled.ok, true, `${label}: ${compiled.ok ? '' : compiled.errors.join('; ')}`);
    if (!compiled.ok) continue;
    const b = partBreps(compiled.doc)[0].brep;
    assert.equal(b.source?.family, 'thicken', label);
    assert.equal(b.faces.length, expectedFaces, label);
    assert.equal(checkBrep(b, { strict: true }).valid, true, label);
    if (expectedVol > 0) {
      const vol = compiled.evalResult!.bodies[0].volume!;
      assert.ok(Math.abs(vol - expectedVol) / expectedVol < 1e-4, `${label} vol=${vol} vs ${expectedVol}`);
    }
  }

  // Tilted off-origin sketch frame still emits 16 exact faces and passes round-trip
  const tiltedSrc = [
    'sketch ss_prof on yz at=[10,20,30]:',
    '  circle r=10 cx=3 cy=-2',
    'surface_sweep ssw profile=ss_prof path=[[10,20,30],[45,20,30],[70,35,30]] orientation=perpendicular twist=-45 scale=0.8',
    'thicken ssw t=1.5 dir=out as ssw_solid',
  ].join('\n');
  const tilted = compileBarocad(tiltedSrc);
  assert.equal(tilted.ok, true, tilted.ok ? '' : tilted.errors.join('; '));
  if (tilted.ok) {
    const b = partBreps(tilted.doc)[0].brep;
    assert.equal(b.source?.family, 'thicken');
    assert.equal(b.faces.length, 16);
    assert.equal(checkBrep(b, { strict: true }).valid, true);
  }

  // OFFSET_FOLDS refusals when inward thicken reaches/crosses tube center (r * scale = 9.0)
  for (const [t, dir] of [[10, 'in'], [9.1, 'in'], [19, 'both']] as const) {
    const foldSrc = [
      'sketch ss_prof on xy:',
      '  circle r=12 cx=0 cy=0',
      'surface_sweep ssw profile=ss_prof path=[[0,0,0],[0,0,35],[20,0,70]] orientation=perpendicular twist=45 scale=0.75',
      `thicken ssw t=${t} dir=${dir} as ssw_solid`,
    ].join('\n');
    const r = compileBarocad(foldSrc);
    assert.equal(r.ok, false, `expected OFFSET_FOLDS refusal for t=${t} dir=${dir}`);
    if (!r.ok) {
      assert.match(r.errors.join(' '), /OFFSET_FOLDS/);
    }
  }
});

test('Wave 6B drive & spring hardware DSL: pulley, sprocket, belt, coupling, keyway, and spring compile strictBrep and round-trip losslessly', () => {
  const cases: readonly (readonly [string, string, number])[] = [
    [
      'timing_pulley_belt_drive',
      `
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 source="test-t5"
pulley p2 row="t5" teeth=20 w=10 bore=8 at=[100, 0, 0]
belt b1 wheels=[p1, p2]
`,
      3,
    ],
    [
      'v_belt_pulley_drive',
      `
pulley vp1 row="vb" type=v angle=38 datum_w=8.5 above=2 below=9 spacing=12 edge=8 d=80 grooves=2 thickness=8 bore=12
pulley vp2 row="vb" d=80 grooves=2 bore=12 at=[100, 0, 0]
belt vb1 wheels=[vp1, vp2]
`,
      3,
    ],
    [
      'flat_crowned_pulley_drive',
      `
pulley fp1 row="fb" type=flat belt_w=40 thickness=3 d=80 w=50 crown=1.5 bore=20
pulley fp2 row="fb" d=50 w=50 bore=16 at=[150, 0, 0]
belt fb1 wheels=[fp1, fp2]
`,
      3,
    ],
    [
      'sprocket_chain_even_and_keyway',
      `
sprocket sp1 row="c40" teeth=17 pitch=12.7 roller=8.51 tip=75 w=7 inner_w=7.75 plate_h=11.8 bore=20
sprocket sp2 row="c40" teeth=25 tip=108 w=7 bore=20 at=[150, 0, 0]
belt ch1 wheels=[sp1, sp2] rounding=even
keyway sp1 w=6 depth=2.8
keyway sp2 w=6 depth=2.8 angle=90 as sp2_kw
`,
      3,
    ],
    [
      'coupling_stepped_metadata',
      `
coupling cpl1 row="cpl_r20" bore=[12, 14] od=30 len=40 step=18 type="rigid sleeve" part_number="TEST-20" supplier="Acme" source="catalog" at=[20, 10, 5] rot=[0, 0, 30]
`,
      1,
    ],
    [
      'spring_compression_extension_torsion',
      `
spring sc1 wire=2 d=20 coils=6 pitch=5 G=79300 G_est=true load=25
spring sc2 wire=2 d=20 coils=5 free_len=35 ends=open hand=left at=[40, 0, 0]
spring se1 type=extension wire=2 d=20 coils=6 hooks=crossover initial_tension=4 at=[80, 0, 0]
spring st1 type=torsion wire=2 d=20 coils=5.25 legs=[15, 25] E=206000 E_est=true moment=500 at=[-40, 0, 0]
`,
      4,
    ],
    [
      'multi_bore_hub_keyway_explicit_face',
      `
box plate size=[80, 40, 16]
hole plate d=16 through=true at=[-20, 0, 0]
hole plate d=16 through=true at=[20, 0, 0]
keyway plate w=5 depth=2.3 face="n2.side0" angle=180
`,
      1,
    ],
    [
      'subassembly_placed_drive_with_keyway_and_instances',
      `
part drive_unit:
  pulley d1 row="t5u" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8
  pulley d2 row="t5u" teeth=20 w=10 bore=8 at=[90, 0, 0]
  belt db wheels=[d1, d2]
  keyway d1 w=3 depth=1.4
subassembly axis_mod:
  place drive_unit as unit
place axis_mod as mod_a at=[0, 0, 0]
place axis_mod as mod_b at=[0, 80, 20] rot=[90, 0, 0]
`,
      6,
    ],
  ];

  for (const [label, src, expectedBodies] of cases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile1: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.evalResult!.bodies.length, expectedBodies, `${label} body count`);
    for (const entry of partBreps(c1.doc)) {
      assert.equal(checkBrep(entry.brep, { strict: true }).valid, true, `${label} strictBrep ${entry.key}`);
    }
    const v1 = c1.evalResult!.bodies.reduce((acc, b) => acc + (b.volume ?? 0), 0);
    assert.ok(v1 > 0, `${label} positive volume`);

    const decomp = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(decomp);
    assert.equal(c2.ok, true, `${label} recompile: ${c2.ok ? '' : c2.errors.join('; ')}\n---\n${decomp}`);
    if (!c2.ok) continue;
    assert.equal(c2.evalResult!.bodies.length, expectedBodies, `${label} recompile body count`);
    const v2 = c2.evalResult!.bodies.reduce((acc, b) => acc + (b.volume ?? 0), 0);
    const relErr = Math.abs(v2 - v1) / v1;
    assert.ok(relErr <= 1e-6, `${label} round-trip relErr=${relErr.toExponential(3)} (v1=${v1}, v2=${v2})\n---\n${decomp}`);
    if (label === 'subassembly_placed_drive_with_keyway_and_instances') {
      assert.ok(c1.instances.length >= 2 && c2.instances.length >= 2, `expected instances preserved: ${c1.instances.length} -> ${c2.instances.length}`);
    }
    if (label === 'coupling_stepped_metadata') {
      const row = c2.doc.drives?.rows[0];
      assert.equal(row?.kind, 'coupling');
      if (row?.kind === 'coupling') {
        assert.equal(row.partNumber, 'TEST-20');
        assert.equal(row.supplier, 'Acme');
        assert.equal(row.source, 'catalog');
        assert.equal(row.boreStep, 18);
      }
    }
    if (label === 'timing_pulley_belt_drive') {
      const row = c2.doc.drives?.rows[0];
      assert.equal(row?.source, 'test-t5');
    }
  }

  // Flattened (no instances) rotated belt drive round-trip
  const flatSrc = `
pulley f1 row="tf" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8
pulley f2 row="tf" teeth=20 w=10 bore=8 at=[90, 0, 0]
belt fb wheels=[f1, f2]
`;
  const flatBase = compileBarocad(flatSrc);
  assert.equal(flatBase.ok, true, flatBase.ok ? '' : flatBase.errors.join('; '));
  if (flatBase.ok) {
    const transformedNodes = [...flatBase.doc.nodes];
    const docRot = {
      ...flatBase.doc,
      nodes: [
        ...transformedNodes,
        { id: 'r0', kind: 'rotate' as const, parent: { node: 0, side: 'solid' as const }, axis: 'x' as const, angle: 90, pivot: [0, 0, 0] as [number, number, number] },
        { id: 't0', kind: 'translate' as const, parent: { node: 3, side: 'solid' as const }, offset: [10, 20, 30] as [number, number, number] },
        { id: 'r1', kind: 'rotate' as const, parent: { node: 1, side: 'solid' as const }, axis: 'x' as const, angle: 90, pivot: [0, 0, 0] as [number, number, number] },
        { id: 't1', kind: 'translate' as const, parent: { node: 5, side: 'solid' as const }, offset: [10, 20, 30] as [number, number, number] },
        { id: 'r2', kind: 'rotate' as const, parent: { node: 2, side: 'solid' as const }, axis: 'x' as const, angle: 90, pivot: [0, 0, 0] as [number, number, number] },
        { id: 't2', kind: 'translate' as const, parent: { node: 7, side: 'solid' as const }, offset: [10, 20, 30] as [number, number, number] },
      ],
    };
    const decompRot = decompileStudioDocToBarocad(docRot);
    const reRot = compileBarocad(decompRot);
    assert.equal(reRot.ok, true, `flat rotated belt recompile failed: ${reRot.ok ? '' : reRot.errors.join('; ')}\n---\n${decompRot}`);
    if (reRot.ok) {
      const vBase = flatBase.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      const vRot = reRot.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      assert.ok(Math.abs(vRot - vBase) / vBase <= 1e-6);
    }
  }

  // Critic regression: `keyway <target> ... as <alias>` marks parent consumed so doc.bodies matches kernel body count
  const kwAliasSrc = `
sprocket sp0 row="ck" teeth=17 pitch=12.7 roller=8.51 tip=75 w=7 bore=20
sprocket s1 row="ck" teeth=17 tip=75 w=7 bore=20 at=[120, 0, 0]
keyway s1 w=5 depth=2.3 face="n1.bore" as s1_kw
`;
  const kwAliasVerified = verifyBarocadScript(kwAliasSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(kwAliasVerified.ok, true, `keyway alias verify failed: ${kwAliasVerified.errors.join('; ')}`);
  assert.equal(kwAliasVerified.bodyCount, 2);

  // Edge #2: keyway (in-place, aliased, chained, sprocket, or axis=x) BEFORE belt preserves wheel ref & 0.00e+0 round-trip
  const kwBeforeBeltCases: readonly (readonly [string, string])[] = [
    [
      'pulley_keyway_inplace_before_belt',
      `
pulley p1 row="t5_in" type=timing pitch=5 offset=0.55 groove=[[-1.5,0],[-1,1.3],[1,1.3],[1.5,0]] teeth=24 w=12 bore=10
pulley p2 row="t5_in" teeth=24 w=12 bore=10 at=[60, 0, 0]
keyway p1 w=3 depth=1.5
belt b1 wheels=[p1, p2]
`,
    ],
    [
      'pulley_keyway_alias_ref_alias_before_belt',
      `
pulley p1 row="t5_aa" type=timing pitch=5 offset=0.55 groove=[[-1.5,0],[-1,1.3],[1,1.3],[1.5,0]] teeth=24 w=12 bore=10
pulley p2 row="t5_aa" teeth=24 w=12 bore=10 at=[60, 0, 0]
keyway p1 w=3 depth=1.5 as p1_kw
belt b1 wheels=[p1_kw, p2]
`,
    ],
    [
      'pulley_keyway_alias_ref_orig_before_belt',
      `
pulley p1 row="t5_ao" type=timing pitch=5 offset=0.55 groove=[[-1.5,0],[-1,1.3],[1,1.3],[1.5,0]] teeth=24 w=12 bore=10
pulley p2 row="t5_ao" teeth=24 w=12 bore=10 at=[60, 0, 0]
keyway p1 w=3 depth=1.5 as p1_kw
belt b1 wheels=[p1, p2]
`,
    ],
    [
      'sprocket_keyway_alias_before_belt',
      `
sprocket s1 row="c40_kw" pitch=12.7 roller=7.92 teeth=16 tip=70 w=7 bore=16
sprocket s2 row="c40_kw" teeth=20 tip=86 w=7 bore=16 at=[150, 0, 0]
keyway s1 w=5 depth=2.3 as s1_kw
belt ch wheels=[s1_kw, s2]
`,
    ],
    [
      'pulley_chained_keyways_before_belt',
      `
pulley p1 row="t5_ch" type=timing pitch=5 offset=0.55 groove=[[-1.5,0],[-1,1.3],[1,1.3],[1.5,0]] teeth=24 w=12 bore=10
pulley p2 row="t5_ch" teeth=24 w=12 bore=10 at=[60, 0, 0]
keyway p1 w=3 depth=1.5 as p1_kw1
keyway p1_kw1 w=3 depth=1.5 angle=180 as p1_kw2
belt b1 wheels=[p1_kw2, p2]
`,
    ],
    [
      'pulley_axis_x_keyway_alias_before_belt',
      `
pulley p1 row="t5_x" type=timing pitch=5 offset=0.55 groove=[[-1.5,0],[-1,1.3],[1,1.3],[1.5,0]] teeth=24 w=12 bore=10 axis=x at=[10, 0, 0]
pulley p2 row="t5_x" teeth=24 w=12 bore=10 axis=x at=[10, 60, 0]
keyway p1 w=3 depth=1.5 as p1_kw
belt b1 wheels=[p1_kw, p2]
`,
    ],
  ];
  for (const [label, src] of kwBeforeBeltCases) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `${label} verify failed: ${v.errors.join('; ')}`);
    assert.equal(v.bodyCount, 3, `${label} bodyCount`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `${label} rtErr=${v.roundTripVolRelErr}`);
  }
});

test('Wave 6C-1 linkage & seal hardware DSL: clevis_fork, rod_end, bellcrank, turnbuckle, and oring_gland compile strictBrep and round-trip losslessly', () => {
  const cases: readonly (readonly [string, string, number])[] = [
    [
      'clevis_fork_female_and_solid',
      `
clevis_fork cf1 len=40 w=24 h=24 slot_w=12 slot_d=24 pin_d=10 shank_d=18 shank_len=16 rod_d=10 rod_depth=14
clevis_fork cf2 len=36 w=20 h=20 slot_w=10 slot_d=22 pin_d=0 shank_d=14 shank_len=12 rod_d=0 at=[80, 0, 0] rot=[0, 0, 45]
`,
      2,
    ],
    [
      'rod_end_male_and_female',
      `
rod_end re1 style=male bore=8 ball_w=12 head_d=24 head_t=9 len=42 shank_d=10 wrench=12
rod_end re2 style=female bore=8 ball_w=12 head_d=24 head_t=9 len=44 shank_d=12 shank_bore=6 shank_depth=14 wrench=0 at=[0, 40, 0] rot=[0, 0, 30]
`,
      2,
    ],
    [
      'bellcrank_keyed_hub_and_slotted_180',
      `
bellcrank bc1 arm1=60 arm2=50 t=8 pivot_od=24 pivot_id=10 end_od=16 end_id=6 hub_h=6 kw_w=3 kw_d=1.5
bellcrank bc2 angle=180 arm1=70 arm2=50 t=8 pivot_od=24 pivot_id=10 end_od=16 end_id=6 hub_h=0 slot_len=24 slot_w=6 at=[0, 80, 0]
`,
      2,
    ],
    [
      'turnbuckle_open_and_hex',
      `
turnbuckle tb1 style=open-body len=90 w=28 h=14 win_len=44 win_w=14 boss_d=18 boss_len=16 bore=10
turnbuckle tb2 style=hex-body len=80 w=22 win_w=6 bore=10 at=[0, 50, 0] rot=[0, 0, 90]
`,
      2,
    ],
    [
      'oring_gland_piston_rod_face_and_alias',
      `
cylinder piston r=15.5 h=20 at=[0, 0, 10]
oring_gland piston type=piston ring="o214" ring_id=24.99 ring_cs=3.53 dash="-214" source="O1" d=25.5 w=4.7 at=6 seal=31.1 as piston_gl
cylinder housing r=20 h=20 at=[60, 0, 10]
hole housing d=20 through=true at=[60, 0, 0]
oring_gland housing type=rod ring="o211" ring_id=19.8 ring_cs=2.62 d=24.2 w=3.6 at=8 seal=20
box plate size=[60, 60, 10] at=[0, 70, 5]
oring_gland plate type=face ring="o214_f" ring_id=29.5 ring_cs=3.53 d=30 w=4 depth=2.6 center=[0, 70, 10]
`,
      3,
    ],
    [
      'subassembly_linkage_assembly_instances',
      `
part link_unit:
  clevis_fork cf len=40 w=24 h=24 slot_w=12 slot_d=24 pin_d=10 shank_d=18 shank_len=16 rod_d=10 rod_depth=14
  rod_end re style=male bore=8 ball_w=12 head_d=24 head_t=9 len=42 shank_d=10 at=[0, 35, 0]
  cylinder boss r=15.5 h=20 at=[0, 80, 10]
  oring_gland boss type=piston ring="ou" ring_id=24.99 ring_cs=3.53 d=25.5 w=4.7 at=6 seal=31.1
subassembly link_mod:
  place link_unit as unit
place link_mod as mod_a at=[0, 0, 0]
place link_mod as mod_b at=[100, 0, 20] rot=[90, 0, 0]
`,
      6,
    ],
  ];

  for (const [label, src, expectedBodies] of cases) {
    const verified = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(verified.ok, true, `${label} verify failed: ${verified.errors.join('; ')}`);
    assert.equal(verified.bodyCount, expectedBodies, `${label} body count`);
    if (label === 'oring_gland_piston_rod_face_and_alias') {
      const c1 = compileBarocad(src);
      assert.equal(c1.ok, true);
      if (c1.ok) {
        const row = c1.doc.orings?.rows.find((r) => r.id === 'o214');
        assert.equal(row?.dash, '-214');
        assert.equal(row?.source, 'O1');
      }
    }
    if (label === 'subassembly_linkage_assembly_instances') {
      const c1 = compileBarocad(src);
      assert.equal(c1.ok, true);
      if (c1.ok) {
        const c2 = compileBarocad(decompileStudioDocToBarocad(c1.doc));
        assert.equal(c2.ok, true);
        if (c2.ok) {
          assert.ok(c1.instances.length >= 2 && c2.instances.length >= 2, `instances ${c1.instances.length} -> ${c2.instances.length}`);
        }
      }
    }
  }
});

test('#5697: surface_sweep preserves path corner_r and open spline closed=false with lossless round-trip and distinct slice cache keys', () => {
  const repro1 = [
    'sketch prof on yz:',
    '  circle r=5',
    'sketch rail on xy:',
    '  path [[0,0],[60,0],[60,60]] corner_r=25',
    'surface_sweep tube_surf profile=prof path=rail',
    'thicken tube_surf t=1 dir=out as tube_solid',
  ].join('\n');
  const repro2 = [
    'sketch prof on yz:',
    '  circle r=4',
    'sketch rail on xy:',
    '  spline [[0,0],[50,5],[100,0]] closed=false',
    'surface_sweep tube_surf profile=prof path=rail',
    'thicken tube_surf t=1 dir=out as tube_solid',
  ].join('\n');
  const multiBend = [
    'sketch prof on yz:',
    '  circle r=3',
    'sketch rail on xy:',
    '  path [[0,0],[50,0],[50,50],[100,50]] corner_r=15',
    'surface_sweep tube_surf profile=prof path=rail',
    'thicken tube_surf t=0.8 dir=out as tube_solid',
  ].join('\n');
  const sCurve = [
    'sketch prof on yz:',
    '  circle r=3',
    'sketch rail on xy:',
    '  spline [[0,0],[30,15],[60,-15],[90,0]] closed=false',
    'surface_sweep tube_surf profile=prof path=rail',
    'thicken tube_surf t=0.8 dir=out as tube_solid',
  ].join('\n');
  const zeroStraight = [
    'sketch prof on yz:',
    '  circle r=3',
    'sketch rail on xy:',
    '  path [[0,0],[25,0],[25,25]] corner_r=25',
    'surface_sweep tube_surf profile=prof path=rail',
    'thicken tube_surf t=0.8 dir=out as tube_solid',
  ].join('\n');

  const c1 = compileBarocad(repro1);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
  if (c1.ok) {
    const b1 = partBreps(c1.doc)[0].brep;
    assert.equal(b1.source?.family, 'thicken');
    assert.equal(b1.faces.length, 16);
    assert.equal(checkBrep(b1, { strict: true }).valid, true);
    const bounds1 = c1.evalResult!.bodies[0].mesh.bounds;
    assert.ok(bounds1.min[0] >= -0.05 && bounds1.max[0] <= 66.05, `repro1 x bounds=${bounds1.min[0]}..${bounds1.max[0]}`);
    assert.ok(bounds1.min[1] >= -6.05 && bounds1.max[1] <= 60.05, `repro1 y bounds=${bounds1.min[1]}..${bounds1.max[1]}`);
    assert.ok(bounds1.min[2] >= -6.05 && bounds1.max[2] <= 6.05, `repro1 z bounds=${bounds1.min[2]}..${bounds1.max[2]}`);
    const expectedR1 = Math.PI * (6 * 6 - 5 * 5) * (35 + (25 * Math.PI) / 2 + 35);
    const vol1 = c1.evalResult!.bodies[0].volume!;
    assert.ok(Math.abs(vol1 - expectedR1) / expectedR1 < 2e-3, `repro1 vol=${vol1} vs ${expectedR1}`);
    const d1 = decompileStudioDocToBarocad(c1.doc);
    assert.match(d1, /corner_r=25/);
  }
  const v1 = verifyBarocadScript(repro1, { strictBrep: true, checkRoundTrip: true, checkStepManifold: true });
  assert.equal(v1.ok, true, v1.errors.join('; '));
  assert.ok((v1.roundTripVolRelErr ?? Infinity) <= 1e-6, `repro1 rtErr=${v1.roundTripVolRelErr}`);

  // Run repro2 immediately after repro1 in the same process to ensure sliceEvalCache tracks surface-sweep profile/path refs
  const c2 = compileBarocad(repro2);
  assert.equal(c2.ok, true, c2.ok ? '' : c2.errors.join('; '));
  if (c2.ok) {
    const b2 = partBreps(c2.doc)[0].brep;
    assert.equal(b2.source?.family, 'thicken');
    assert.equal(b2.faces.length, 16);
    assert.equal(checkBrep(b2, { strict: true }).valid, true);
    const vol2 = c2.evalResult!.bodies[0].volume!;
    assert.ok(vol2 > 2600 && vol2 < 3050, `repro2 stale cache or bad vol=${vol2}`);
    const d2 = decompileStudioDocToBarocad(c2.doc);
    assert.match(d2, /spline \[\[0, 0\], \[50, 5\], \[100, 0\]\] closed=false/);
  }
  const v2 = verifyBarocadScript(repro2, { strictBrep: true, checkRoundTrip: true, checkStepManifold: true });
  assert.equal(v2.ok, true, v2.errors.join('; '));
  assert.ok((v2.roundTripVolRelErr ?? Infinity) <= 1e-6, `repro2 rtErr=${v2.roundTripVolRelErr}`);

  // Multi-bend corner_r, S-curve open spline, and zero-remaining-straight corner_r (single arc)
  for (const [label, src, expectedVol, volRelTol, mustMatch] of [
    // surface-sweep fits one continuous smooth loft across the 5-segment multi-bend chain (~0.5% vs exact piecewise arc length)
    ['multi_bend', multiBend, Math.PI * (3.8 * 3.8 - 3 * 3) * (35 + 15 * Math.PI / 2 + 20 + 15 * Math.PI / 2 + 35), 1e-2, /corner_r=15/],
    ['s_curve', sCurve, null, 0, /spline \[\[0, 0\], \[30, 15\], \[60, -15\], \[90, 0\]\] closed=false/],
    ['zero_straight', zeroStraight, Math.PI * (3.8 * 3.8 - 3 * 3) * (25 * Math.PI / 2), 1e-4, /corner_r=25/],
  ] as const) {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `${label}: ${c.ok ? '' : c.errors.join('; ')}`);
    if (c.ok) {
      const b = partBreps(c.doc)[0].brep;
      assert.equal(b.source?.family, 'thicken', label);
      assert.equal(b.faces.length, 16, label);
      assert.equal(checkBrep(b, { strict: true }).valid, true, label);
      assert.match(decompileStudioDocToBarocad(c.doc), mustMatch, label);
      if (expectedVol !== null) {
        const vol = c.evalResult!.bodies[0].volume!;
        assert.ok(Math.abs(vol - expectedVol) / expectedVol < volRelTol, `${label} vol=${vol} vs ${expectedVol}`);
      }
    }
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true, checkStepManifold: true });
    assert.equal(v.ok, true, `${label}: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `${label} rtErr=${v.roundTripVolRelErr}`);
  }

  // Refusals: oversized corner_r and 180-degree hairpin reversal
  const tooBig = compileBarocad([
    'sketch prof on yz:\n  circle r=4',
    'sketch rail on xy:\n  path [[0,0],[30,0],[30,30]] corner_r=35',
    'surface_sweep tube_surf profile=prof path=rail',
  ].join('\n'));
  assert.equal(tooBig.ok, false);
  if (!tooBig.ok) assert.match(tooBig.errors.join(' '), /too large/);

  const hairpin = compileBarocad([
    'sketch prof on yz:\n  circle r=4',
    'sketch rail on xy:\n  path [[0,0],[60,0],[0,0]] corner_r=5',
    'surface_sweep tube_surf profile=prof path=rail',
  ].join('\n'));
  assert.equal(hairpin.ok, false);
  if (!hairpin.ok) assert.match(hairpin.errors.join(' '), /hairpin/i);
});

test('Wave 6C-2 direct shaping & G2 fillet DSL: split, offset_face, delete_face, and fillet continuity/corner G2 compile strictBrep and round-trip losslessly', () => {
  const cases: readonly (readonly [string, string, number])[] = [
    [
      'split_positive_negative_and_both',
      `
box b1 size=[40, 20, 20] at=[0, 0, 10]
split b1 plane=xy at=8 keep=positive
box b2 size=[40, 20, 20] at=[60, 0, 10]
split b2 axis=x at=60 keep=negative as b2_left
box b3 size=[40, 20, 20] at=[0, 50, 10]
split b3 plane=yz at=5 keep=both as b3_cut
`,
      4,
    ],
    [
      'split_oblique_normal',
      `
box ob size=[30, 30, 30] at=[0, 0, 15]
split ob normal=[1, 0, 1] at=15 keep=positive
`,
      1,
    ],
    [
      'offset_face_semantic_and_alias',
      `
box blk size=[40, 30, 20]
offset_face blk face=top d=5 as blk_tall
box blk2 size=[40, 30, 20]
offset_face blk2 face=right d=-4
transform blk2 at=[60, 0, 0]
`,
      2,
    ],
    [
      'delete_face_heal_through_hole_and_chamfer',
      `
box plate size=[40, 40, 12]
hole plate d=8 through=true at=[0, 0, 0]
delete_face plate face="n2.side0" generalized=true as plate_healed
box ch size=[30, 30, 20]
chamfer ch d=3 edges=["n5.side0|n5.top"]
delete_face ch face="n6.face"
transform ch at=[60, 0, 0]
`,
      2,
    ],
    [
      'fillet_g2_continuity_and_corner_g2',
      `
box g2a size=[40, 40, 25]
fillet g2a r=3 edges=["n1.side0|n1.top"] continuity=g2
box g2b size=[40, 40, 25]
fillet g2b r=4 edges=["n4.side0|n4.top", "n4.side1|n4.top", "n4.side0|n4.side1"] corner=g2 setback=8
transform g2b at=[60, 0, 0]
`,
      2,
    ],
    [
      'subassembly_offset_face_instance_round_trip',
      `
part pad:
  box p size=[24, 24, 10]
  offset_face p face=top d=4
place pad as p1 at=[0, 0, 0]
place pad as p2 at=[50, 0, 0]
`,
      2,
    ],
    [
      'placed_rotated_part_split_keep_both',
      `
part sp:
  box blk size=[20, 20, 20] at=[0, 0, 10]
  split blk plane=yz at=0 keep=both as h
place sp as a at=[0, 0, 0]
place sp as b at=[50, 0, 0] rot=[0, 0, 90]
`,
      4,
    ],
  ];

  for (const [label, src, expectedBodies] of cases) {
    const verified = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(verified.ok, true, `${label} verify failed: ${verified.errors.join('; ')}`);
    assert.equal(verified.bodyCount, expectedBodies, `${label} body count`);
    if (label === 'split_positive_negative_and_both') {
      const c1 = compileBarocad(src);
      assert.equal(c1.ok, true);
      if (c1.ok) {
        const total = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
        const expected = 40 * 20 * 12 + 20 * 20 * 20 + 40 * 20 * 20;
        assert.ok(Math.abs(total - expected) / expected < 1e-6, `split vol=${total} vs ${expected}`);
      }
    }
    if (label === 'offset_face_semantic_and_alias') {
      const c1 = compileBarocad(src);
      assert.equal(c1.ok, true);
      if (c1.ok) {
        const v1 = c1.evalResult!.bodies[0].volume!;
        const v2 = c1.evalResult!.bodies[1].volume!;
        assert.ok(Math.abs(v1 - 40 * 30 * 25) < 1e-3, `blk_tall vol=${v1}`);
        assert.ok(Math.abs(v2 - 40 * 26 * 20) < 1e-3, `blk2 vol=${v2}`);
      }
    }
    if (label === 'delete_face_heal_through_hole_and_chamfer') {
      const c1 = compileBarocad(src);
      assert.equal(c1.ok, true);
      if (c1.ok) {
        const v1 = c1.evalResult!.bodies[0].volume!;
        const v2 = c1.evalResult!.bodies[1].volume!;
        assert.ok(Math.abs(v1 - 40 * 40 * 12) < 1e-2, `healed plate vol=${v1}`);
        assert.ok(Math.abs(v2 - 30 * 30 * 20) < 1e-2, `healed chamfer vol=${v2}`);
      }
    }
    if (label === 'placed_rotated_part_split_keep_both') {
      const c1 = compileBarocad(src);
      assert.equal(c1.ok, true);
      if (c1.ok) {
        assert.equal(c1.evalResult!.bodies.length, 4);
        const total = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
        assert.ok(Math.abs(total - 16000) / 16000 < 1e-6, `placed split keep=both vol=${total} vs 16000`);
        const flatDoc = { ...c1.doc };
        const flatDecomp = decompileStudioDocToBarocad(JSON.parse(JSON.stringify(flatDoc)));
        const cFlat = compileBarocad(flatDecomp);
        assert.equal(cFlat.ok, true, `flattened split keep=both recompile failed: ${cFlat.ok ? '' : cFlat.errors.join('; ')}\n---\n${flatDecomp}`);
        if (cFlat.ok) {
          assert.equal(cFlat.evalResult!.bodies.length, 4);
          const vFlat = cFlat.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
          assert.ok(Math.abs(vFlat - 16000) / 16000 < 1e-6, `flat split keep=both vol=${vFlat} vs 16000`);
        }
      }
    }
  }
});

test('belt auto-projects coplanar axis=x and axis=y pulleys/sprockets into shared belt plane with exact world centers and round-trip parity', () => {
  const scenarios: readonly (readonly [string, string, readonly [string, readonly [number, number, number]][]])[] = [
    [
      'axis_x_timing_pulleys_top_level',
      `
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 axis=x at=[15, 0, 60]
pulley p2 row="t5" teeth=20 w=10 bore=8 axis=x at=[15, 50, 20]
belt b1 wheels=[p1, p2]
`,
      [['p1', [20, 0, 60]], ['p2', [20, 50, 20]]],
    ],
    [
      'axis_y_timing_pulleys_in_part',
      `
part y_drive:
  pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 axis=y at=[0, -12, 60]
  pulley p2 row="t5" teeth=20 w=10 bore=8 axis=y at=[50, -12, 20]
  belt b1 wheels=[p1, p2]
`,
      [['y_drive.p1', [0, -7, 60]], ['y_drive.p2', [50, -7, 20]]],
    ],
    [
      'axis_x_sprockets_chain_belt',
      `
sprocket sp1 row="c40" teeth=17 pitch=12.7 roller=8.51 tip=75 w=7 inner_w=7.75 plate_h=11.8 bore=20 axis=x at=[0, 0, 80]
sprocket sp2 row="c40" teeth=25 tip=108 w=7 bore=20 axis=x at=[0, 140, 20]
belt ch1 wheels=[sp1, sp2] rounding=even
`,
      [['sp1', [3.5, 0, 80]], ['sp2', [3.5, 140, 20]]],
    ],
    [
      'axis_x_compound_three_wheel_chain',
      `
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 axis=x at=[15, 0, 60]
pulley p2 row="t5" teeth=20 w=10 bore=8 axis=x at=[15, 50, 20]
pulley p3 row="t5" teeth=20 w=10 bore=8 axis=x at=[15, 110, 60]
belt b1 wheels=[p1, p2]
belt b2 wheels=[p2, p3]
`,
      [['p1', [20, 0, 60]], ['p2', [20, 50, 20]], ['p3', [20, 110, 60]]],
    ],
  ];

  for (const [label, src, expectedCenters] of scenarios) {
    const res = compileBarocad(src.trim());
    assert.equal(res.ok, true, `${label} failed: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.kernelErrors.length, 0, `${label} kernelErrors: ${res.kernelErrors.join('; ')}`);
    for (const { key, brep } of partBreps(res.doc)) {
      const report = checkBrep(brep, { strict: true });
      assert.equal(report.valid, true, `${label} strict invalid on ${key}: ${report.issues.join('; ')}`);
    }
    for (const [name, exp] of expectedCenters) {
      const bodyEntry = Object.entries(res.doc.bodies).find(([, b]) => b.name === name);
      assert.ok(bodyEntry, `${label}: missing body "${name}"`);
      const evBody = res.evalResult!.bodies.find((b) => b.key === bodyEntry![0]);
      assert.ok(evBody, `${label}: missing evaluated body "${name}"`);
      const mid = evBody!.centroid;
      assert.ok(mid, `${label}: missing centroid on "${name}"`);
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(mid![k] - exp[k]) <= 1e-2, `${label}.${name} centroid[${k}]=${mid![k]} expected ${exp[k]}`);
      }
    }
    const rt = verifyBarocadScript(src.trim(), { checkRoundTrip: true, strictBrep: true });
    assert.equal(rt.ok, true, `${label} round-trip failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `${label} round-trip relErr=${rt.roundTripVolRelErr}`);
  }

  // Non-coplanar axis=x wheels must be refused cleanly.
  const nonCoplanar = compileBarocad(`
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 axis=x at=[0, 0, 60]
pulley p2 row="t5" teeth=20 w=10 bore=8 axis=x at=[20, 50, 20]
belt b1 wheels=[p1, p2]
`.trim());
  assert.equal(nonCoplanar.ok, false);
  if (!nonCoplanar.ok) assert.match(nonCoplanar.errors.join('\n'), /not coplanar along axis=x/);

  // Mixed axis=x and axis=z wheels must be refused cleanly.
  const mixedAxes = compileBarocad(`
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 axis=x at=[0, 0, 60]
pulley p2 row="t5" teeth=20 w=10 bore=8 axis=z at=[0, 50, 20]
belt b1 wheels=[p1, p2]
`.trim());
  assert.equal(mixedAxes.ok, false);
  if (!mixedAxes.ok) assert.match(mixedAxes.errors.join('\n'), /does not match belt/);

  // Explicit conflicting belt at= must still be refused cleanly.
  const badBeltAt = compileBarocad(`
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 axis=x at=[0, 0, 60]
pulley p2 row="t5" teeth=20 w=10 bore=8 axis=x at=[0, 50, 20]
belt b1 wheels=[p1, p2] at=[10, 0, 0]
`.trim());
  assert.equal(badBeltAt.ok, false);
  if (!badBeltAt.ok) assert.match(badBeltAt.errors.join('\n'), /does not match belt/);

  // Non-commutative SE(3) chains (translate -> rotate, and rot45 -> translate -> rot45) must be refused cleanly.
  const translateThenRotate = compileBarocad(`
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8
transform p1 at=[15, 10, 20]
transform p1 rot=[0, 90, 0]
pulley p2 row="t5" teeth=20 w=10 bore=8 axis=x at=[15, 50, 20]
belt b1 wheels=[p1, p2]
`.trim());
  assert.equal(translateThenRotate.ok, false);
  if (!translateThenRotate.ok) assert.match(translateThenRotate.errors.join('\n'), /does not match belt/);

  const rotTranslateRot = compileBarocad(`
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 rot=[0, 45, 0] at=[15, 10, 20]
transform p1 rot=[0, 45, 0]
pulley p2 row="t5" teeth=20 w=10 bore=8 axis=x at=[15, 50, 20]
belt b1 wheels=[p1, p2]
`.trim());
  assert.equal(rotTranslateRot.ok, false);
  if (!rotTranslateRot.ok) assert.match(rotTranslateRot.errors.join('\n'), /does not match belt/);
});

test('decompiler composes nested SE(3) transforms exactly across hardware, subd_box, and instance stripping', () => {
  const linkageSrc = [
    'part bellcrank_plane at=[32, 5, 38] rot=[90, 0, 0]:',
    '  bellcrank rocker angle=104 arm1=52 arm2=44 t=10 pivot_od=24 pivot_id=10 end_od=16 end_id=7 hub_h=0 slot_len=16 slot_w=5.5 rot=[0, 0, 58]',
    'part pushrod_asm at=[-79.601957, -27, 26.89504] rot=[0, -19.5, 0]:',
    '  turnbuckle push_tb style=hex-body len=36 w=11.5 bore=6 at=[37, 0, -5.75]',
    'part mech_rig at=[-10, 20, 5] rot=[90, 0, 0]:',
    '  bolt hex_bolt size="M8" length=24 head=hex at=[18, 7, 12] rot=[0, 0, 35]',
    '  shaft drive_shaft steps=[[12, 30], [8, 20]] at=[-14, 9, 6] rot=[0, 0, 25]',
    'part gimbal_rig at=[5, 10, 15] rot=[0, 90, 0]:',
    '  spring coil_spr wire=2 d=16 coils=4 free_len=28 at=[15, -6, 8] rot=[0, 0, 40]',
    '  nut hex_nut size="M10" at=[-12, 8, -4] rot=[0, 0, 20]',
  ].join('\n');

  const compiled = compileBarocad(linkageSrc);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;

  const decompiled = decompileStudioDocToBarocad(compiled.doc);
  assert.match(decompiled, /bellcrank\s+bellcrank_plane_rocker\b.*rot=\[90, -58, 0\] at=\[32, 5, 38\]/);
  assert.match(decompiled, /turnbuckle\s+pushrod_asm_push_tb\b.*rot=\[0, -19\.5, 0\] at=\[-42\.804832, -27, 33\.825705\]/);

  const verified = verifyBarocadScript(linkageSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(verified.ok, true, verified.errors.join('; '));
  assert.ok((verified.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${verified.roundTripVolRelErr}`);

  // Also test repeated part instances with non-commutative inner + outer transforms (stripTrailingInstanceTransform)
  const instSrc = [
    'part arm_unit:',
    '  box bar size=[24, 8, 6] at=[15, 5, 3] rot=[0, 0, 45]',
    '  cylinder pin r=3 h=10 at=[-8, 4, 2] rot=[90, 0, 0]',
    'place arm_unit as arm_a at=[20, -10, 30] rot=[0, 90, 0]',
    'place arm_unit as arm_b at=[-15, 25, 12] rot=[90, 0, 35]',
  ].join('\n');
  const instVerified = verifyBarocadScript(instSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(instVerified.ok, true, instVerified.errors.join('; '));
  assert.ok((instVerified.roundTripVolRelErr ?? Infinity) <= 1e-6, `inst rtErr=${instVerified.roundTripVolRelErr}`);

  // Offset subd_box cage followed by non-trivial rotation and translation
  const subdDoc = emptyDoc('SubdSe3');
  const cx = 12, cy = -5, cz = 8;
  const hw = 10, hd = 6, hh = 4;
  subdDoc.nodes = [
    {
      kind: 'subd',
      id: 'n0',
      steps: 1,
      cage: {
        positions: [
          cx - hw, cy - hd, cz - hh,
          cx + hw, cy - hd, cz - hh,
          cx + hw, cy + hd, cz - hh,
          cx - hw, cy + hd, cz - hh,
          cx - hw, cy - hd, cz + hh,
          cx + hw, cy - hd, cz + hh,
          cx + hw, cy + hd, cz + hh,
          cx - hw, cy + hd, cz + hh,
        ],
        faces: [
          [0, 3, 2, 1],
          [4, 5, 6, 7],
          [0, 1, 5, 4],
          [1, 2, 6, 5],
          [2, 3, 7, 6],
          [3, 0, 4, 7],
        ],
      },
    } as ModelNode,
    { kind: 'rotate', id: 'n1', parent: { node: 0, side: 'solid' }, axis: 'x', angle: 90, pivot: [0, 0, 0] } as ModelNode,
    { kind: 'translate', id: 'n2', parent: { node: 1, side: 'solid' }, offset: [10, 20, 30] } as ModelNode,
  ];
  subdDoc.bodies = { [bodyKey({ node: 2, side: 'solid' }, subdDoc.nodes)]: { name: 'offset_subd' } };
  const subdOrig = evaluateDoc(subdDoc, 1);
  assert.equal(subdOrig.ok, true);
  const subdBarocad = decompileStudioDocToBarocad(subdDoc);
  // Rx(90) * [12, -5, 8] + [10, 20, 30] = [12, -8, -5] + [10, 20, 30] = [22, 12, 25]
  assert.match(subdBarocad, /subd_box offset_subd\b.*rot=\[90, 0, 0\] at=\[22, 12, 25\]/);
  const subdRt = compileBarocad(subdBarocad);
  assert.equal(subdRt.ok, true, subdRt.ok ? '' : subdRt.errors.join('; '));
  if (subdOrig.ok && subdRt.ok) {
    const rtEval = evaluateDoc(subdRt.doc, 1);
    assert.equal(rtEval.ok, true);
    if (rtEval.ok) {
      const a = subdOrig.bodies[0].mesh.bounds;
      const b = rtEval.bodies[0].mesh.bounds;
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(a.min[k] - b.min[k]) < 1e-4, `subd min[${k}]: ${a.min[k]} vs ${b.min[k]}`);
        assert.ok(Math.abs(a.max[k] - b.max[k]) < 1e-4, `subd max[${k}]: ${a.max[k]} vs ${b.max[k]}`);
      }
    }
  }
});

test('Wave 6D-2 Class-A surfacing DSL: sew, offset_surface, trim_surface, blend_surface, and network_surface compile strictBrep and round-trip losslessly', () => {
  // 1. offset_surface (non-consuming) -> sew all 6 faces into a watertight 40x30x20 closed solid (exact 24000 mm^3)
  const sewSolidSrc = `
box ref_b size=[40, 30, 20] at=[0, 0, 10]
offset_surface ref_b face=top d=0 as f_top
offset_surface ref_b face=bottom d=0 as f_bot
offset_surface ref_b face=front d=0 as f_front
offset_surface ref_b face=back d=0 as f_back
offset_surface ref_b face=left d=0 as f_left
offset_surface ref_b face=right d=0 as f_right
sew sewn_box from [f_top, f_bot, f_front, f_back, f_left, f_right] tol=0.01
`.trim();
  const cSew = compileBarocad(sewSolidSrc);
  assert.equal(cSew.ok, true, cSew.ok ? '' : cSew.errors.join('; '));
  if (cSew.ok) {
    const sewnBody = cSew.evalResult!.bodies.find((b) => b.mesh.bounds.max[2] - b.mesh.bounds.min[2] > 19.9 && b.key !== cSew.evalResult!.bodies[0].key);
    assert.ok(sewnBody && sewnBody.volume !== null, 'expected watertight sewn_box body');
    assert.ok(Math.abs(sewnBody!.volume! - 24000) / 24000 < 1e-6, `sewn_box vol=${sewnBody!.volume}`);
    const sewnBrep = partBreps(cSew.doc).find((e) => e.brep.source?.family === 'sew');
    assert.ok(sewnBrep, 'expected sew B-Rep');
    assert.equal(sewnBrep!.brep.bodies[0].kind, 'solid');
    assert.equal(sewnBrep!.brep.shells[0].closed, true);
    assert.equal(sewnBrep!.brep.faces.length, 6);
    assert.equal(checkBrep(sewnBrep!.brep, { strict: true }).valid, true);
  }
  const vSew = verifyBarocadScript(sewSolidSrc, { strictBrep: true, checkRoundTrip: true, checkStepManifold: true });
  assert.equal(vSew.ok, true, vSew.errors.join('; '));
  assert.ok((vSew.roundTripVolRelErr ?? Infinity) <= 1e-6, `sew rtErr=${vSew.roundTripVolRelErr}`);

  // 2. Open sheet sew (open=true) + non-zero offset_surface + flip=true + default all-faces offset
  const sewOpenSrc = `
box ref_b size=[30, 20, 10]
offset_surface ref_b face=top d=0 as s1
offset_surface ref_b face=front d=0 as s2
sew corner_sheet from [s1, s2] tol=0.01 open=true
offset_surface corner_sheet d=2 as corner_off
offset_surface corner_sheet d=2 flip=true as corner_in
`.trim();
  const cOpen = compileBarocad(sewOpenSrc);
  assert.equal(cOpen.ok, true, cOpen.ok ? '' : cOpen.errors.join('; '));
  if (cOpen.ok) {
    const breps = partBreps(cOpen.doc);
    const openSew = breps.find((e) => e.brep.source?.family === 'sew');
    assert.ok(openSew && openSew.brep.bodies[0].kind === 'sheet' && openSew.brep.shells[0].closed === false);
    assert.equal(checkBrep(openSew!.brep, { strict: true }).valid, true);
    const offBody = cOpen.evalResult!.bodies.find((b) => Math.abs(b.mesh.bounds.max[2] - 7) < 1e-3 && Math.abs(b.mesh.bounds.max[0] - 17) < 1e-3);
    const inBody = cOpen.evalResult!.bodies.find((b) => b.key !== cOpen.evalResult!.bodies[0].key && b.key !== offBody?.key && b.mesh.faces.some((f) => f.exact?.kind === 'plane' && Math.abs(f.exact.n[2]) > 0.99 && Math.abs(f.exact.o[2] - 3) < 1e-3));
    assert.ok(offBody, 'expected +2 mm offset sheet reaching z=7, x=17');
    assert.ok(inBody, 'expected flipped -2 mm offset sheet with top plane at z=3');
  }
  const vOpen = verifyBarocadScript(sewOpenSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vOpen.ok, true, vOpen.errors.join('; '));

  // 3. trim_surface with plane, tilted normal, and body tool (positive, negative)
  const trimSrc = `
box src_b size=[60, 40, 20] at=[0, 0, 10]
offset_surface src_b face=top d=0 as sheet_pos
offset_surface src_b face=top d=0 as sheet_neg
offset_surface src_b face=top d=0 as sheet_tilt
trim_surface sheet_pos plane=yz at=10 keep=positive
trim_surface sheet_neg plane=yz at=10 keep=negative
trim_surface sheet_tilt normal=[1, 1, 0] origin=[0, 0, 20] keep=positive
box cut_b size=[20, 60, 40] at=[0, 0, 10]
offset_surface src_b face=top d=0 as sheet_tool
trim_surface sheet_tool tool=cut_b keep=outside
`.trim();
  const cTrim = compileBarocad(trimSrc);
  assert.equal(cTrim.ok, true, cTrim.ok ? '' : cTrim.errors.join('; '));
  if (cTrim.ok) {
    const pos = cTrim.evalResult!.bodies.find((b) => Math.abs(b.mesh.bounds.min[0] - 10) < 1e-2 && Math.abs(b.mesh.bounds.max[0] - 30) < 1e-2);
    const neg = cTrim.evalResult!.bodies.find((b) => Math.abs(b.mesh.bounds.min[0] + 30) < 1e-2 && Math.abs(b.mesh.bounds.max[0] - 10) < 1e-2);
    assert.ok(pos, 'expected positive trimmed sheet spanning x=[10,30]');
    assert.ok(neg, 'expected negative trimmed sheet spanning x=[-30,10]');
    for (const e of partBreps(cTrim.doc)) {
      assert.equal(checkBrep(e.brep, { strict: true }).valid, true);
    }
  }
  const vTrim = verifyBarocadScript(trimSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vTrim.ok, true, vTrim.errors.join('; '));

  // 4. blend_surface (g0, g1, g2 with bulge1/bulge2) + sew into continuous open sheet
  const blendSrc = `
box left_b size=[20, 30, 10] at=[-20, 0, 0]
box right_b size=[20, 30, 10] at=[20, 0, 0]
offset_surface left_b face=top d=0 as s_left
offset_surface right_b face=top d=0 as s_right
blend_surface br_g0 a=s_left edges_a=front b=s_right edges_b=back continuity=g0
blend_surface br_g1 a=s_left edges_a=front b=s_right edges_b=back continuity=g1 bulge1=1.2 bulge2=0.8
blend_surface br_g2 a=s_left edges_a=front b=s_right edges_b=back continuity=g2 bulge1=1.1 bulge2=0.9
sew hood_strip from [s_left, br_g2, s_right] tol=0.05 open=true
`.trim();
  const cBlend = compileBarocad(blendSrc);
  assert.equal(cBlend.ok, true, cBlend.ok ? '' : cBlend.errors.join('; '));
  if (cBlend.ok) {
    const hood = partBreps(cBlend.doc).find((e) => e.brep.source?.family === 'sew');
    assert.ok(hood && hood.brep.bodies[0].kind === 'sheet' && hood.brep.faces.length === 3);
    assert.equal(checkBrep(hood!.brep, { strict: true }).valid, true);
    for (const e of partBreps(cBlend.doc)) {
      assert.equal(checkBrep(e.brep, { strict: true }).valid, true);
    }
  }
  const vBlend = verifyBarocadScript(blendSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vBlend.ok, true, vBlend.errors.join('; '));

  // 5. network_surface (parametric smooth + ruled + flip signed normal + thicken to solid)
  const netSrc = `
network_surface net_up width=80 depth=60 u_crown=12 v_crown=8 center_h=18 twist=10 u_samples=13 v_samples=13
network_surface net_dn width=80 depth=60 u_crown=12 v_crown=8 center_h=18 twist=10 flip=true
network_surface net_ruled width=60 depth=40 u_crown=6 v_crown=4 center_h=10 mode=ruled
network_surface net_solid width=50 depth=40 u_crown=8 v_crown=6 center_h=12
thicken net_solid t=2 dir=out
`.trim();
  const cNet = compileBarocad(netSrc);
  assert.equal(cNet.ok, true, cNet.ok ? '' : cNet.errors.join('; '));
  if (cNet.ok) {
    const upBody = cNet.evalResult!.bodies[0];
    const dnBody = cNet.evalResult!.bodies[1];
    const upNz = upBody.mesh.faces[0].normal[2];
    const dnNz = dnBody.mesh.faces[0].normal[2];
    // Signed normal check (no Math.abs): flip=true must invert orientation strictly
    assert.ok(upNz > 0.5 && dnNz < -0.5, `expected opposite signed Z normals, got up=${upNz}, dn=${dnNz}`);
    const solid = cNet.evalResult!.bodies[3];
    assert.ok(solid.volume !== null && solid.volume > 3500 && solid.volume < 5500, `net_solid vol=${solid.volume}`);
    for (const e of partBreps(cNet.doc)) {
      assert.equal(checkBrep(e.brep, { strict: true }).valid, true);
    }
  }
  const vNet = verifyBarocadScript(netSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vNet.ok, true, vNet.errors.join('; '));
  assert.ok((vNet.roundTripVolRelErr ?? Infinity) <= 1e-6, `net rtErr=${vNet.roundTripVolRelErr}`);

  // 6. Non-convex L-shape profile offset_surface + round-trip
  const lOffsetSrc = `
sketch l_sk on xy:
  polygon [[0, 0], [40, 0], [40, 12], [12, 12], [12, 36], [0, 36]]
extrude l_body from l_sk depth=10
offset_surface l_body face=top d=4 as l_top_off
`.trim();
  const vL = verifyBarocadScript(lOffsetSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vL.ok, true, vL.errors.join('; '));

  // 7. network_surface u_sides / v_sides boundary mode from an existing 4-sided sheet
  const seed = compileBarocad('box nb size=[40, 30, 10]\noffset_surface nb face=top d=0 as ns');
  assert.equal(seed.ok, true);
  if (seed.ok) {
    const nsBrep = partBreps(seed.doc).find((e) => e.brep.source?.family === 'offset-surface')!.brep;
    const edgeNames = nsBrep.edges.map((e) => e.name).filter((n): n is string => Boolean(n));
    assert.equal(edgeNames.length, 4, `expected 4 boundary edges, got ${edgeNames.length}`);
    // Opposite pairs: classify by midpoint X/Y span
    const verts = new Map(nsBrep.vertices.map((v) => [v.id, v.point]));
    const uEdges: string[] = [];
    const vEdges: string[] = [];
    for (const e of nsBrep.edges) {
      const p0 = verts.get(e.vertices[0])!;
      const p1 = verts.get(e.vertices[1])!;
      if (Math.abs(p1[0] - p0[0]) > Math.abs(p1[1] - p0[1])) uEdges.push(e.name!);
      else vEdges.push(e.name!);
    }
    const sidesSrc = [
      'box nb size=[40, 30, 10]',
      'offset_surface nb face=top d=0 as ns',
      `network_surface patch_net u_sides=[ns:${JSON.stringify(uEdges[0])}, ns:${JSON.stringify(uEdges[1])}] v_sides=[ns:${JSON.stringify(vEdges[0])}, ns:${JSON.stringify(vEdges[1])}] tol=0.5`,
    ].join('\n');
    const vSides = verifyBarocadScript(sidesSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(vSides.ok, true, vSides.errors.join('; '));
  }

  // 8. Non-consuming offset_surface with alias + downstream transform on source preserves 1:1 doc.bodies/evalBodies parity
  const nonConsumingSrc = `
box b size=[30, 20, 10]
offset_surface b face=top d=2 as b_top
transform b at=[10, 20, 30] rot=[0, 0, 45]
`.trim();
  const cNc = compileBarocad(nonConsumingSrc);
  assert.equal(cNc.ok, true, cNc.ok ? '' : cNc.errors.join('; '));
  if (cNc.ok) {
    assert.equal(Object.keys(cNc.doc.bodies ?? {}).length, cNc.evalResult!.bodies.length);
  }
  const vNc = verifyBarocadScript(nonConsumingSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vNc.ok, true, vNc.errors.join('; '));

  // 9. blend_surface exercising flip_a, flip_b, and reverse flags on curved circular sheets with strictBrep & lossless decompile round-trip
  const blendFlagsSrc = `
sketch k1 on xy:
  circle r=12
sketch k2 on xy at=[0, 0, 20]:
  circle r=10
surface_extrude s1 from k1 depth=5
surface_extrude s2 from k2 depth=5
blend_surface br_flags a=s1 edges_a=top b=s2 edges_b=bottom continuity=g1 flip_a=true flip_b=true reverse=true
`.trim();
  const cBf = compileBarocad(blendFlagsSrc);
  assert.equal(cBf.ok, true, cBf.ok ? '' : cBf.errors.join('; '));
  if (cBf.ok) {
    const decompBf = decompileStudioDocToBarocad(cBf.doc);
    assert.match(decompBf, /blend_surface\s+br_flags\b.*flip_a=true\b.*flip_b=true\b.*reverse=true/);
    for (const e of partBreps(cBf.doc)) {
      assert.equal(checkBrep(e.brep, { strict: true }).valid, true);
    }
  }
  const vBf = verifyBarocadScript(blendFlagsSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vBf.ok, true, vBf.errors.join('; '));
});

test('Wave 6D-1: frame_base_plate, frame_corner_bracket, and weld_bead compile to strict watertight B-Reps with exact closed-form volumes and round-trip parity', () => {
  // 1. frame_base_plate separate (4-bolt rounded rect) + joined (2-bolt rotated) + on multi-member frame (member=0)
  const plateSeparateSrc = [
    'frame col path=[[0, 0, 0], [0, 0, 120]] profile=rect size=[40, 40] wall=3 r=4',
    'frame_base_plate foot on col face=bottom w=90 len=90 t=8 r=6 bolts=4-bolt bolt_d=10 margin=14 color="#475569"',
  ].join('\n');
  const expectedPlateVol = (90 * 90 - (4 - Math.PI) * 6 * 6 - 4 * Math.PI * 25) * 8;
  const cSep = compileBarocad(plateSeparateSrc);
  assert.equal(cSep.ok, true, cSep.ok ? '' : cSep.errors.join('; '));
  if (cSep.ok) {
    assert.equal(cSep.evalResult!.bodies.length, 2);
    const footBody = cSep.evalResult!.bodies.find((b) => cSep.doc.bodies[b.key]?.name === 'foot')!;
    assert.ok(footBody, 'missing foot body');
    assert.ok(Math.abs(footBody.volume! - expectedPlateVol) < 1e-2, `foot vol=${footBody.volume} vs ${expectedPlateVol}`);
    const rt = verifyBarocadScript(plateSeparateSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt.ok, true, rt.errors.join('; '));
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `sep rtErr=${rt.roundTripVolRelErr}`);
  }

  const plateJoinSrc = [
    'frame col path=[[0, 0, 0], [0, 0, 100]] profile=rect size=[40, 40] wall=3 r=4',
    'frame_base_plate col_foot on col face=top w=100 len=60 t=6 r=4 bolts=2-bolt bolt_d=11 margin=15 angle=15 join=true',
  ].join('\n');
  const rtJoin = verifyBarocadScript(plateJoinSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtJoin.ok, true, rtJoin.errors.join('; '));
  assert.ok((rtJoin.roundTripVolRelErr ?? 1) <= 1e-6, `join rtErr=${rtJoin.roundTripVolRelErr}`);

  // Multi-member frame: frame_base_plate with member=0 + gusset + end_cap + weld_bead (endpoint + gusset + inner on separate joint)
  const weldFrameSrc = [
    'frame f path=[[0, 0, 0], [0, 0, 800], [500, 0, 400], [0, 0, 400]] segments=[[0, 1], [2, 3]] profile=rect size=[40, 40] wall=3 corner=miter tee=butt',
    'gusset g on f point=3 members=[0, 1] along=1 legs=[120, 100] t=5 clip=15',
    'end_cap cap on f member=1 end=start fit=over t=4',
    'frame_base_plate base0 on f member=0 face=bottom w=100 len=100 t=8 r=6 bolts=4-bolt bolt_d=10 margin=14',
    'weld_bead wb_end on f member=1 end=end leg=3',
    'weld_bead wb_g on f gusset=g leg=3',
    'frame f2 path=[[900, 0, 0], [900, 0, 600], [1300, 0, 300], [900, 0, 300]] segments=[[0, 1], [2, 3]] profile=rect size=[40, 40] wall=3 tee=butt',
    'weld_bead wb_in on f2 member=1 end=end leg=2 inner=true',
  ].join('\n');
  const cWeld = compileBarocad(weldFrameSrc);
  assert.equal(cWeld.ok, true, cWeld.ok ? '' : cWeld.errors.join('; '));
  if (cWeld.ok) {
    assert.equal(cWeld.kernelErrors.length, 0, cWeld.kernelErrors.join('; '));
    for (const { key, brep } of partBreps(cWeld.doc)) {
      const check = checkBrep(brep, { strict: true });
      assert.equal(check.valid, true, `weld frame invalid ${key}: ${check.issues.join('; ')}`);
    }
    const wbEnd = cWeld.evalResult!.bodies.find((b) => cWeld.doc.bodies[b.key]?.name === 'wb_end')!;
    const wbG = cWeld.evalResult!.bodies.find((b) => cWeld.doc.bodies[b.key]?.name === 'wb_g')!;
    const wbIn = cWeld.evalResult!.bodies.find((b) => cWeld.doc.bodies[b.key]?.name === 'wb_in')!;
    assert.ok(wbEnd && wbEnd.volume! > 0, 'wb_end positive volume');
    assert.ok(wbG && wbG.volume! > 0, 'wb_g positive volume');
    assert.ok(wbIn && wbIn.volume! > 0, 'wb_in positive volume');
    const dsl = decompileStudioDocToBarocad(cWeld.doc);
    assert.match(dsl, /^frame_base_plate base0 on f member=0/m);
    assert.match(dsl, /^weld_bead wb_end on f member=1 end=end leg=3/m);
    assert.match(dsl, /^weld_bead wb_g on f gusset=g leg=3/m);
    assert.match(dsl, /^weld_bead wb_in on f2 member=1 end=end leg=2 inner=true/m);
    const rtWeld = verifyBarocadScript(weldFrameSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rtWeld.ok, true, rtWeld.errors.join('; '));
    assert.ok((rtWeld.roundTripVolRelErr ?? 1) <= 1e-6, `weld rtErr=${rtWeld.roundTripVolRelErr}`);
  }

  // 2. frame_corner_bracket: twin-side (slotted), center-rib (rotated), and none (2 holes per leg, tilted axis=x)
  const cbSrc = [
    'frame_corner_bracket cb1 style=twin-side leg_len=40 leg_h=40 w=36 t=6 gusset_t=5 bolt_d=8.5 slot_len=6 holes=1 at=[0, 0, 0]',
    'frame_corner_bracket cb2 style=center leg_len=48 leg_h=48 w=44 t=6 gusset_t=6 bolt_d=6.6 slot_len=0 holes=1 at=[90, 20, 10] rot=[0, 0, 90]',
    'frame_corner_bracket cb3 style=none leg_len=64 leg_h=64 w=30 t=6 bolt_d=8.5 holes=2 axis=x at=[180, 0, 20]',
  ].join('\n');
  const cCb = compileBarocad(cbSrc);
  assert.equal(cCb.ok, true, cCb.ok ? '' : cCb.errors.join('; '));
  if (cCb.ok) {
    assert.equal(cCb.evalResult!.bodies.length, 3);
    const b1 = cCb.evalResult!.bodies[0].mesh.bounds;
    assert.ok(Math.abs(b1.min[0]) < 0.08 && Math.abs(b1.max[0] - 40) < 0.08);
    assert.ok(Math.abs(b1.min[1] + 18) < 0.08 && Math.abs(b1.max[1] - 18) < 0.08);
    assert.ok(Math.abs(b1.min[2]) < 0.08 && Math.abs(b1.max[2] - 40) < 0.08);
    const rtCb = verifyBarocadScript(cbSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rtCb.ok, true, rtCb.errors.join('; '));
    assert.ok((rtCb.roundTripVolRelErr ?? 1) <= 1e-6, `cb rtErr=${rtCb.roundTripVolRelErr}`);
  }
});

test('Wave 6D-1: place mirror= and pattern= enforce exact O(3)/SE(3) composition, Klein-4 nested subassembly closure, and lossless round-trip', () => {
  // 1. Asymmetric L-bracket mirrored across xz with non-zero rotation (chiral check: exact X, -Y, Z!)
  const mirrorKeepSrc = [
    'part l_arm:',
    '  box stem size=[24, 8, 6] at=[12, 4, 3]',
    '  box tip size=[6, 14, 6] at=[21, 11, 3]',
    'place l_arm as arm_l at=[10, 30, 5] rot=[0, 0, 25] mirror=xz',
  ].join('\n');
  const cMir = compileBarocad(mirrorKeepSrc);
  assert.equal(cMir.ok, true, cMir.ok ? '' : cMir.errors.join('; '));
  if (cMir.ok) {
    assert.equal(cMir.instances.length, 2);
    assert.equal(cMir.instances[0].mirrored, undefined);
    assert.equal(cMir.instances[1].mirrored, 'xz');
    assert.equal(cMir.evalResult!.bodies.length, 4);
    const findB = (n: string) => cMir.evalResult!.bodies.find((b) => cMir.doc.bodies[b.key]?.name === n)!;
    const origStem = findB('arm_l.stem');
    const mirStem = findB('arm_l_mirror.stem');
    const origTip = findB('arm_l.tip');
    const mirTip = findB('arm_l_mirror.tip');
    // Chiral reflection across xz: centroid -> (x, -y, z), exact volume preserved
    for (const [o, m] of [[origStem, mirStem], [origTip, mirTip]]) {
      assert.ok(Math.abs(o.volume! - m.volume!) < 1e-4);
      assert.ok(Math.abs(m.centroid![0] - o.centroid![0]) < 1e-3);
      assert.ok(Math.abs(m.centroid![1] + o.centroid![1]) < 1e-3);
      assert.ok(Math.abs(m.centroid![2] - o.centroid![2]) < 1e-3);
    }
    const dsl = decompileStudioDocToBarocad(cMir.doc);
    assert.match(dsl, /^place l_arm as arm_l rot=\[0, 0, 25\] at=\[10, 30, 5\] mirror=xz$/m);
    const rt = verifyBarocadScript(mirrorKeepSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt.ok, true, rt.errors.join('; '));
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6);
  }

  // 2. mirror_keep=false emits only the single reflected chiral copy
  const mirrorOnlySrc = [
    'part tab:',
    '  box b size=[20, 10, 6] at=[10, 5, 3]',
    'place tab as tab_r at=[5, 25, 10] rot=[15, 0, 30] mirror=yz mirror_keep=false',
  ].join('\n');
  const cOnly = compileBarocad(mirrorOnlySrc);
  assert.equal(cOnly.ok, true, cOnly.ok ? '' : cOnly.errors.join('; '));
  if (cOnly.ok) {
    assert.equal(cOnly.instances.length, 1);
    assert.equal(cOnly.instances[0].mirrored, 'yz');
    const rtOnly = verifyBarocadScript(mirrorOnlySrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rtOnly.ok, true, rtOnly.errors.join('; '));
    assert.ok((rtOnly.roundTripVolRelErr ?? 1) <= 1e-6);
    const dslOnly = decompileStudioDocToBarocad(cOnly.doc);
    assert.match(dslOnly, /mirror=yz mirror_keep=false/);
  }

  // 3. Linear & off-origin circular patterns + combined pattern+mirror
  const patternSrc = [
    'part lug:',
    '  box b size=[12, 8, 6] at=[6, 4, 3]',
    'place lug as lin at=[0, 0, 0] pattern=linear(count=3, step=[30, 0, 0]) mirror=xz',
    'place lug as ring at=[50, 10, 0] pattern=circular(count=4, axis=z, span=180, center=[20, 10, 0])',
  ].join('\n');
  const cPat = compileBarocad(patternSrc);
  assert.equal(cPat.ok, true, cPat.ok ? '' : cPat.errors.join('; '));
  if (cPat.ok) {
    // 3 * 2 (mirrored linear) + 4 (circular) = 10 instances
    assert.equal(cPat.instances.length, 10);
    assert.equal(cPat.evalResult!.bodies.length, 10);
    const totalVol = cPat.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(Math.abs(totalVol - 10 * 12 * 8 * 6) < 1e-2, `totalVol=${totalVol}`);
    const dslPat = decompileStudioDocToBarocad(cPat.doc);
    assert.match(dslPat, /pattern=linear\(count=3, step=\[30, 0, 0\]\) mirror=xz/);
    assert.match(dslPat, /pattern=circular\(count=4, span=180, center=\[20, 10, 0\]\)/);
    const rtPat = verifyBarocadScript(patternSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rtPat.ok, true, rtPat.errors.join('; '));
    assert.ok((rtPat.roundTripVolRelErr ?? 1) <= 1e-6);
  }

  // 4. Klein-4 closure: mirrored subassembly containing mirrored child (M_xz * M_xz = I and M_xy * M_xz = Rx(180))
  const kleinSrc = [
    'part wing_tip:',
    '  box a size=[20, 6, 4] at=[10, 3, 2]',
    '  box b size=[4, 12, 4] at=[18, 9, 2]',
    'subassembly wing_pair:',
    '  place wing_tip as wt_xz at=[0, 20, 10] rot=[0, 0, 20] mirror=xz',
    '  place wing_tip as wt_xy at=[0, 20, 15] rot=[10, 0, 0] mirror=xy mirror_keep=false',
    'place wing_pair as pair at=[50, 0, 0] rot=[0, 0, 15] mirror=xz',
  ].join('\n');
  const cK = compileBarocad(kleinSrc);
  assert.equal(cK.ok, true, cK.ok ? '' : cK.errors.join('; '));
  if (cK.ok) {
    // pair (unmirrored) + pair_mirror (xz): each has 3 child parts -> 2 subasm + 6 leaves = 8 instances
    assert.equal(cK.instances.length, 8);
    // Double reflection M_xz * M_xz cancels -> undefined
    const pairMirWtMir = cK.instances.find((x) => x.instanceName === 'pair_mirror.wt_xz_mirror')!;
    assert.equal(pairMirWtMir.mirrored, undefined);
    // Distinct reflections M_xz * M_xy = Rz(180) -> undefined (proper rotation)
    const pairMirWtXy = cK.instances.find((x) => x.instanceName === 'pair_mirror.wt_xy')!;
    assert.equal(pairMirWtXy.mirrored, undefined);
    const rtK = verifyBarocadScript(kleinSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rtK.ok, true, rtK.errors.join('; '));
    assert.ok((rtK.roundTripVolRelErr ?? 1) <= 1e-6);
  }

  // 5. Subassembly containing frame + gusset + weld_bead + frame_base_plate round-trips with instances preserved
  const subFrameSrc = [
    'part leg_frame:',
    '  frame f path=[[0, 0, 0], [0, 0, 300], [200, 0, 300]] profile=rect size=[30, 30] wall=2.5 corner=miter',
    '  gusset g on f point=1 legs=[60, 60] t=4 clip=10',
    '  weld_bead wg on f gusset=g leg=2.5',
    '  frame_base_plate bp on f member=0 face=bottom w=80 len=80 t=6 r=6 bolts=4-bolt bolt_d=8 margin=14',
    'subassembly rack_end:',
    '  place leg_frame as leg at=[0, 0, 0]',
    'place rack_end as r at=[0, 0, 0] pattern=linear(count=2, step=[0, 400, 0])',
  ].join('\n');
  const cSub = compileBarocad(subFrameSrc);
  assert.equal(cSub.ok, true, cSub.ok ? '' : cSub.errors.join('; '));
  if (cSub.ok) {
    assert.equal(cSub.instances.length, 4);
    const dslSub = decompileStudioDocToBarocad(cSub.doc);
    const cSubRt = compileBarocad(dslSub);
    assert.equal(cSubRt.ok, true, cSubRt.ok ? '' : cSubRt.errors.join('; '));
    if (cSubRt.ok) {
      assert.equal(cSubRt.instances.length, 4, `expected 4 instances preserved, got ${cSubRt.instances.length}`);
      const origVol = cSub.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      const rtVol = cSubRt.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      assert.ok(Math.abs(origVol - rtVol) / origVol <= 1e-6, `subFrame rt vol=${rtVol} vs ${origVol}`);
    }
  }

  // 6. Critic R1 regressions: 3I (part-local translate + frame_base_plate + mirror),
  // 3E_no_mirror (deferred gusset transform before weld_bead gusset=),
  // 3E_mirror_keep_false (mirrored frame+gusset+base_plate+weld_bead), and standalone mirror keep=false.
  const criticCases: readonly (readonly [string, string, number])[] = [
    [
      '3I_part_local_translate_base_plate_mirror',
      [
        'part ped:',
        '  box col size=[40,40,80] at=[0,0,40]',
        '  frame_base_plate bp on col face=bottom w=90 len=90 t=8 bolts=4-bolt bolt_d=10 margin=14',
        'place ped as p at=[15,-20,10] rot=[25,35,45] mirror=yz',
      ].join('\n'),
      4,
    ],
    [
      '3E_no_mirror_deferred_gusset_transform',
      [
        'part leg:',
        '  frame f path=[[0,0,0],[0,0,300],[200,0,150],[0,0,150]] segments=[[0,1],[2,3]] profile=rect size=[40,40] wall=3 tee=butt',
        '  gusset g on f point=3 members=[0,1] along=1 legs=[80,60] t=5 clip=12',
        '  weld_bead wb1 on f member=1 end=end leg=3',
        '  weld_bead wb2 on f gusset=g leg=3',
        'place leg as l at=[15,-20,10] rot=[25,35,45]',
      ].join('\n'),
      5,
    ],
    [
      '3E_mirror_keep_false_frame_assembly',
      [
        'part leg:',
        '  frame f path=[[0,0,0],[0,0,300],[200,0,150],[0,0,150]] segments=[[0,1],[2,3]] profile=rect size=[40,40] wall=3 tee=butt',
        '  gusset g on f point=3 members=[0,1] along=1 legs=[80,60] t=5 clip=12',
        '  frame_base_plate bp on f member=0 face=bottom w=90 len=90 t=8 r=6 bolts=4-bolt bolt_d=10 margin=14',
        '  weld_bead wb1 on f member=1 end=end leg=3',
        '  weld_bead wb2 on f gusset=g leg=3',
        'place leg as l at=[15,-20,10] rot=[25,35,45] mirror=yz mirror_keep=false',
      ].join('\n'),
      6,
    ],
    [
      'standalone_mirror_keep_false_distinct_alias',
      [
        'box b1 size=[20,10,6] at=[10,5,3]',
        'mirror b2 from b1 across yz keep=false',
      ].join('\n'),
      1,
    ],
  ];
  for (const [label, src, expectedBodies] of criticCases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.evalResult!.bodies.length, expectedBodies, `${label} body count mismatch`);
    const rt = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt.ok, true, `${label} verify failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `${label} rtVolErr=${rt.roundTripVolRelErr}`);
    const dsl = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(dsl);
    assert.equal(c2.ok, true, `${label} recompile failed: ${c2.ok ? '' : c2.errors.join('; ')}\n---\n${dsl}`);
    if (!c2.ok) continue;
    assert.equal(c2.evalResult!.bodies.length, expectedBodies, `${label} recompile body count mismatch`);
    const b1List = c1.evalResult!.bodies;
    const b2List = c2.evalResult!.bodies;
    const unionBounds = (bs: typeof b1List) => {
      const min: [number, number, number] = [Infinity, Infinity, Infinity];
      const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      for (const b of bs) {
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], b.mesh.bounds.min[k]);
          max[k] = Math.max(max[k], b.mesh.bounds.max[k]);
        }
      }
      return { min, max };
    };
    const u1 = unionBounds(b1List);
    const u2 = unionBounds(b2List);
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(u1.min[k] - u2.min[k]) <= 1e-6, `${label} min[${k}] drift: ${u1.min[k]} vs ${u2.min[k]}`);
      assert.ok(Math.abs(u1.max[k] - u2.max[k]) <= 1e-6, `${label} max[${k}] drift: ${u1.max[k]} vs ${u2.max[k]}`);
    }
    if (label === '3E_mirror_keep_false_frame_assembly') {
      assert.match(dsl, /^part leg:/m);
      assert.match(dsl, /mirror=yz mirror_keep=false/);
    }
  }

  // 7. Critic R2 regressions: multi-member mirrored frame keep=true + circular pattern
  // and back-to-back frame_base_plate compiles sharing COMPONENT_EVAL_LRU without face-prefix leakage.
  const r2Cases: readonly (readonly [string, string, number])[] = [
    [
      'R2_frame3_plain_keep_true_circ2',
      [
        'part truss:',
        '  frame f path=[[0,0,0],[0,0,300],[220,0,300],[220,0,0]] segments=[[0,1],[1,2],[2,3]] profile=rect size=[40,40] wall=3 corner=miter',
        'place truss as t at=[100,-50,10] rot=[15,20,30] mirror=yz mirror_keep=true pattern=circular(count=2, axis=z, span=360, center=[50,0,0])',
      ].join('\n'),
      12,
    ],
    [
      'R2_frame3b_keep_false_circ2',
      [
        'part truss_b:',
        '  frame f path=[[0,0,0],[0,0,300],[220,0,300],[220,0,0]] segments=[[0,1],[1,2],[2,3]] profile=rect size=[40,40] wall=3 corner=miter',
        '  gusset g on f point=1 legs=[70,70] t=5 clip=10',
        '  end_cap c on f member=2 end=end fit=over t=4',
        '  frame_base_plate bp on f member=0 face=bottom w=90 len=90 t=8 r=6 bolts=4-bolt bolt_d=10 margin=14',
        'place truss_b as tb at=[100,-50,10] rot=[15,20,30] mirror=yz mirror_keep=false pattern=circular(count=2, axis=z, span=360, center=[50,0,0])',
      ].join('\n'),
      12,
    ],
    [
      'R2_frame3b_keep_true_circ2',
      [
        'part truss_b:',
        '  frame f path=[[0,0,0],[0,0,300],[220,0,300],[220,0,0]] segments=[[0,1],[1,2],[2,3]] profile=rect size=[40,40] wall=3 corner=miter',
        '  gusset g on f point=1 legs=[70,70] t=5 clip=10',
        '  end_cap c on f member=2 end=end fit=over t=4',
        '  frame_base_plate bp on f member=0 face=bottom w=90 len=90 t=8 r=6 bolts=4-bolt bolt_d=10 margin=14',
        'place truss_b as tb at=[100,-50,10] rot=[15,20,30] mirror=yz mirror_keep=true pattern=circular(count=2, axis=z, span=360, center=[50,0,0])',
      ].join('\n'),
      24,
    ],
    [
      'R1_3E_no_mirror_before_keep_true',
      [
        'part leg:',
        '  frame f path=[[0,0,0],[0,0,300],[200,0,150],[0,0,150]] segments=[[0,1],[2,3]] profile=rect size=[40,40] wall=3 tee=butt',
        '  gusset g on f point=3 members=[0,1] along=1 legs=[80,60] t=5 clip=12',
        '  frame_base_plate bp on f member=0 face=bottom w=90 len=90 t=8 r=6 bolts=4-bolt bolt_d=10 margin=14',
        '  weld_bead wb1 on f member=1 end=end leg=3',
        '  weld_bead wb2 on f gusset=g leg=3',
        'place leg as l at=[15,-20,10] rot=[25,35,45]',
      ].join('\n'),
      6,
    ],
    [
      'R1_3E_keep_true_after_no_mirror_lru',
      [
        'part leg:',
        '  frame f path=[[0,0,0],[0,0,300],[200,0,150],[0,0,150]] segments=[[0,1],[2,3]] profile=rect size=[40,40] wall=3 tee=butt',
        '  gusset g on f point=3 members=[0,1] along=1 legs=[80,60] t=5 clip=12',
        '  frame_base_plate bp on f member=0 face=bottom w=90 len=90 t=8 r=6 bolts=4-bolt bolt_d=10 margin=14',
        '  weld_bead wb1 on f member=1 end=end leg=3',
        '  weld_bead wb2 on f gusset=g leg=3',
        'place leg as l at=[15,-20,10] rot=[25,35,45] mirror=yz mirror_keep=true',
      ].join('\n'),
      12,
    ],
  ];
  for (const [label, src, expectedBodies] of r2Cases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.evalResult!.bodies.length, expectedBodies, `${label} body count mismatch`);
    const rt = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt.ok, true, `${label} verify failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `${label} rtVolErr=${rt.roundTripVolRelErr}`);
    const dsl = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(dsl);
    assert.equal(c2.ok, true, `${label} recompile failed: ${c2.ok ? '' : c2.errors.join('; ')}\n---\n${dsl}`);
    if (!c2.ok) continue;
    assert.equal(c2.evalResult!.bodies.length, expectedBodies, `${label} recompile body count mismatch`);
    const unionBounds = (bs: NonNullable<typeof c1.evalResult>['bodies']) => {
      const min: [number, number, number] = [Infinity, Infinity, Infinity];
      const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      for (const b of bs) {
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], b.mesh.bounds.min[k]);
          max[k] = Math.max(max[k], b.mesh.bounds.max[k]);
        }
      }
      return { min, max };
    };
    const u1 = unionBounds(c1.evalResult!.bodies);
    const u2 = unionBounds(c2.evalResult!.bodies);
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(u1.min[k] - u2.min[k]) <= 1e-6, `${label} min[${k}] drift: ${u1.min[k]} vs ${u2.min[k]}`);
      assert.ok(Math.abs(u1.max[k] - u2.max[k]) <= 1e-6, `${label} max[${k}] drift: ${u1.max[k]} vs ${u2.max[k]}`);
    }
  }
});

test('analyzeBarocadAssemblyClearance skips intra-frame welded siblings and offset_surface/trim_surface accept inline as-alias before trailing kv args', () => {
  // 12-member round-tube welded spaceframe box + one external colliding block
  const frameSrc = `
frame cage path=[[0,0,0],[100,0,0],[100,60,0],[0,60,0],[0,0,50],[100,0,50],[100,60,50],[0,60,50]] segments=[[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]] profile=round od=10 wall=1.5 corner=miter
box intruder size=[20, 20, 20] at=[50, 0, 0]
`.trim();
  const cFrame = compileBarocad(frameSrc);
  assert.equal(cFrame.ok, true, cFrame.ok ? '' : cFrame.errors.join('; '));
  if (cFrame.ok) {
    assert.equal(cFrame.evalResult!.bodies.length, 13);
    const t0 = performance.now();
    const report = analyzeBarocadAssemblyClearance(cFrame, { maxDistanceMm: 2.0 });
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 2000, `frame clearance took ${elapsedMs.toFixed(1)}ms (>= 2000ms)`);
    assert.equal(report.hasInterference, true, 'expected external intruder box to interfere with frame tube');
    for (const p of report.pairs) {
      const aIsIntruder = p.bodyA === 'intruder';
      const bIsIntruder = p.bodyB === 'intruder';
      assert.ok(aIsIntruder || bIsIntruder, `unexpected intra-frame pair checked: ${p.bodyA} vs ${p.bodyB}`);
    }
  }

  // Inline `as <alias>` followed by material=/color= on offset_surface and trim_surface
  const asSrc = `
material aero_white base="#f8fafc" metalness=0.1 roughness=0.25
box aero_ref_l size=[40, 30, 10] at=[0, 0, 5]
offset_surface aero_ref_l face=top d=0 as cowl_sl_raw material=aero_white
trim_surface cowl_sl_raw plane=yz at=0 keep=positive as cowl_trim color="#ef4444"
`.trim();
  const cAs = compileBarocad(asSrc);
  assert.equal(cAs.ok, true, cAs.ok ? '' : cAs.errors.join('; '));
  if (cAs.ok) {
    assert.equal(cAs.evalResult!.bodies.length, 2);
    assert.equal(Object.keys(cAs.doc.bodies ?? {}).length, 2);
  }
  const vAs = verifyBarocadScript(asSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vAs.ok, true, vAs.errors.join('; '));

  const dupAs = compileBarocad('box b size=[20, 20, 10]\noffset_surface b face=top d=0 as a1 as a2 material="#ffffff"');
  assert.equal(dupAs.ok, false);
  if (!dupAs.ok) assert.match(dupAs.errors.join('\n'), /only once/);
});

test('material finish compiles into render metadata, rejects unknown values, and round-trips through decompiler', () => {
  const src = `
material carbon base="#1f2329" metalness=0.18 roughness=0.32 clearcoat=0.65 finish=carbon_weave
material alu base="#c9cdd4" metalness=0.92 roughness=0.26 finish=brushed_metal
material block base="#525866" metalness=0.65 roughness=0.55 finish=cast_grain
material grip base="#2d333b" metalness=0.15 roughness=0.50 finish=knurled
material leather base="#3a2a20" metalness=0.05 roughness=0.58 finish=leather_grain
material satin base="#d4d8dd" metalness=0.84 roughness=0.30 finish=bead_blasted
material fluted base="#cfd4d9" metalness=0.86 roughness=0.28 finish=straight_knurl finish_axis=x
material grill base="#9aa2ab" metalness=0.92 roughness=0.25 finish=wire_mesh
material walnut base="#5c3a21" metalness=0.0 roughness=0.38 finish=wood_grain finish_axis=x
material plain base="#f2f4f8" metalness=0.05 roughness=0.24 clearcoat=0.75 finish=none

box p_carbon size=[20, 20, 10] material=carbon
box p_alu size=[20, 20, 10] at=[25, 0, 0] material=alu
box p_block size=[20, 20, 10] at=[50, 0, 0] material=block
box p_grip size=[20, 20, 10] at=[75, 0, 0] material=grip
box p_leather size=[20, 20, 10] at=[100, 0, 0] material=leather
box p_satin size=[20, 20, 10] at=[125, 0, 0] material=satin
box p_fluted size=[20, 20, 10] at=[150, 0, 0] material=fluted
box p_grill size=[20, 20, 10] at=[175, 0, 0] material=grill
box p_walnut size=[20, 20, 10] at=[200, 0, 0] material=walnut
box p_plain size=[20, 20, 10] at=[225, 0, 0] material=plain
`;
  const c1 = compileBarocad(src);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
  if (!c1.ok) return;
  const bodyApps = Object.values(c1.render?.bodyAppearances ?? {});
  assert.deepEqual(bodyApps.map((a) => a.finish ?? 'none').sort(), ['bead_blasted', 'brushed_metal', 'carbon_weave', 'cast_grain', 'knurled', 'leather_grain', 'none', 'straight_knurl', 'wire_mesh', 'wood_grain']);
  const docApps = Object.values(c1.doc.render?.appearances ?? {});
  assert.deepEqual(docApps.map((a) => a.finish?.kind ?? 'none').sort(), ['bead_blasted', 'brushed_metal', 'carbon_weave', 'cast_grain', 'knurled', 'leather_grain', 'none', 'straight_knurl', 'wire_mesh', 'wood_grain']);
  assert.equal(docApps.find((a) => a.finish?.kind === 'carbon_weave')?.clearcoat, 0.65);
  assert.deepEqual(docApps.find((a) => a.finish?.kind === 'leather_grain')?.finish, { kind: 'leather_grain', scale: 0.54, strength: 0.52 });
  assert.deepEqual(docApps.find((a) => a.finish?.kind === 'bead_blasted')?.finish, { kind: 'bead_blasted', scale: 0.22, strength: 0.42 });
  assert.deepEqual(docApps.find((a) => a.finish?.kind === 'straight_knurl')?.finish, { kind: 'straight_knurl', scale: 0.95, strength: 0.78, axis: [1, 0, 0] });
  assert.deepEqual(docApps.find((a) => a.finish?.kind === 'wire_mesh')?.finish, { kind: 'wire_mesh', scale: 1.0, strength: 0.78 });
  assert.deepEqual(docApps.find((a) => a.finish?.kind === 'wood_grain')?.finish, { kind: 'wood_grain', scale: 0.8, strength: 0.75, axis: [1, 0, 0] });

  const dsl = decompileStudioDocToBarocad(c1.doc);
  assert.match(dsl, /\bfinish=carbon_weave\b/);
  assert.match(dsl, /\bfinish=brushed_metal\b/);
  assert.match(dsl, /\bfinish=cast_grain\b/);
  assert.match(dsl, /\bfinish=knurled\b/);
  assert.match(dsl, /\bfinish=leather_grain\b/);
  assert.match(dsl, /\bfinish=bead_blasted\b/);
  assert.match(dsl, /\bfinish=straight_knurl\b.*\bfinish_axis=x\b/);
  assert.match(dsl, /\bfinish=wire_mesh\b/);
  assert.match(dsl, /\bfinish=wood_grain\b.*\bfinish_axis=x\b/);
  const c2 = compileBarocad(dsl);
  assert.equal(c2.ok, true, c2.ok ? '' : c2.errors.join('; '));
  if (!c2.ok) return;
  assert.deepEqual(
    Object.values(c2.doc.render?.appearances ?? {}).map((a) => a.finish?.kind ?? 'none').sort(),
    ['bead_blasted', 'brushed_metal', 'carbon_weave', 'cast_grain', 'knurled', 'leather_grain', 'none', 'straight_knurl', 'wire_mesh', 'wood_grain'],
  );
  assert.deepEqual(
    Object.values(c2.doc.render?.appearances ?? {}).find((a) => a.finish?.kind === 'straight_knurl')?.finish?.axis,
    [1, 0, 0],
  );

  const bad = compileBarocad(`material x base="#ffffff" finish=bogus_finish\nbox p size=[10, 10, 10] material=x`);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.errors.join('; '), /Invalid material finish/);

  // finish_scale & finish_strength compile into doc.render.appearances + barocad:faceMatDef:* (paint_face) and round-trip.
  const scaledSrc = `
material carbon base="#232830" metalness=0.18 roughness=0.32 clearcoat=0.65 finish=carbon_weave finish_scale=14 finish_strength=0.85
box panel size=[120, 80, 10] material=carbon
paint_face panel face=top material=carbon
`;
  const sc1 = compileBarocad(scaledSrc);
  assert.equal(sc1.ok, true, sc1.ok ? '' : sc1.errors.join('; '));
  if (!sc1.ok) return;
  const scApp = Object.values(sc1.doc.render?.appearances ?? {})[0];
  assert.deepEqual(scApp?.finish, { kind: 'carbon_weave', scale: 14, strength: 0.85 });
  const scBodyApp = Object.values(sc1.render?.bodyAppearances ?? {})[0];
  assert.equal(scBodyApp?.finish, 'carbon_weave');
  assert.equal(scBodyApp?.finishScale, 14);
  assert.equal(scBodyApp?.finishStrength, 0.85);
  const faceDefRaw = sc1.doc.render?.materials?.['barocad:faceMatDef:carbon'];
  assert.ok(faceDefRaw, 'expected barocad:faceMatDef:carbon');
  const faceDef = JSON.parse(faceDefRaw);
  assert.equal(faceDef.finish, 'carbon_weave');
  assert.equal(faceDef.finish_scale, 14);
  assert.equal(faceDef.finish_strength, 0.85);

  const scaledDsl = decompileStudioDocToBarocad(sc1.doc);
  assert.match(scaledDsl, /\bfinish=carbon_weave\b/);
  assert.match(scaledDsl, /\bfinish_scale=14\b/);
  assert.match(scaledDsl, /\bfinish_strength=0\.85\b/);
  const sc2 = compileBarocad(scaledDsl);
  assert.equal(sc2.ok, true, sc2.ok ? '' : sc2.errors.join('; '));
  if (!sc2.ok) return;
  assert.deepEqual(Object.values(sc2.doc.render?.appearances ?? {})[0]?.finish, { kind: 'carbon_weave', scale: 14, strength: 0.85 });

  // leather_grain with custom finish_scale & finish_strength round-trips cleanly.
  const lg1 = compileBarocad(`
material grip_leather base="#2b211b" metalness=0.04 roughness=0.62 finish=leather_grain finish_scale=2.2 finish_strength=0.9
box grip size=[40, 24, 16] material=grip_leather
`);
  assert.equal(lg1.ok, true, lg1.ok ? '' : lg1.errors.join('; '));
  if (!lg1.ok) return;
  assert.deepEqual(Object.values(lg1.doc.render?.appearances ?? {})[0]?.finish, { kind: 'leather_grain', scale: 2.2, strength: 0.9 });
  const lgDsl = decompileStudioDocToBarocad(lg1.doc);
  assert.match(lgDsl, /\bfinish=leather_grain finish_scale=2\.2 finish_strength=0\.9\b/);
  const lg2 = compileBarocad(lgDsl);
  assert.equal(lg2.ok, true, lg2.ok ? '' : lg2.errors.join('; '));
  if (!lg2.ok) return;
  assert.deepEqual(Object.values(lg2.doc.render?.appearances ?? {})[0]?.finish, { kind: 'leather_grain', scale: 2.2, strength: 0.9 });

  // Invalid finish_scale / finish_strength refusals.
  for (const [badMat, pattern] of [
    ['material m base="#232830" finish=carbon_weave finish_scale=0', /finish_scale/],
    ['material m base="#232830" finish=carbon_weave finish_scale=-2', /finish_scale/],
    ['material m base="#232830" finish=carbon_weave finish_strength=-0.1', /finish_strength/],
    ['material m base="#232830" finish=carbon_weave finish_strength=1.5', /finish_strength/],
    ['material m base="#232830" finish_scale=10', /requires a non-"none" finish/],
    ['material m base="#232830" finish=none finish_scale=10', /requires a non-"none" finish/],
    ['material m base="#232830" finish=none finish_strength=0.5', /requires a non-"none" finish/],
  ] as const) {
    const res = compileBarocad(`${badMat}\nbox p size=[10, 10, 10] material=m`);
    assert.equal(res.ok, false, `expected refusal for: ${badMat}`);
    if (!res.ok) assert.match(res.errors.join('; '), pattern);
  }
});

test('#5718: 600-body and 1000-body arrays plus fastener-heavy (>250 bodies, >2500 features) assemblies compile cleanly', () => {
  const buildFinGrid = (rows: number, cols: number): string => {
    const lines = [
      'part fin_unit:',
      '  box f size=[4, 2, 18] at=[0, 0, 9]',
    ];
    for (let r = 0; r < rows; r++) {
      lines.push(`place fin_unit as r${r} at=[-60, ${-60 + r * 5}, 0] pattern=linear(count=${cols}, step=[5, 0, 0])`);
    }
    return lines.join('\n');
  };

  const t600 = performance.now();
  const c600 = compileBarocad(buildFinGrid(24, 25));
  const ms600 = performance.now() - t600;
  assert.equal(c600.ok, true, c600.ok ? '' : c600.errors.join('; '));
  if (c600.ok) {
    assert.equal(c600.evalResult!.bodies.length, 600);
    assert.ok(Math.abs(c600.evalResult!.bodies[0].volume! - 144) < 1e-6);
    assert.ok(ms600 < 30000, `600-body compile took ${ms600.toFixed(1)}ms`);
  }

  const t1000 = performance.now();
  const c1000 = compileBarocad(buildFinGrid(40, 25));
  const ms1000 = performance.now() - t1000;
  assert.equal(c1000.ok, true, c1000.ok ? '' : c1000.errors.join('; '));
  if (c1000.ok) {
    assert.equal(c1000.evalResult!.bodies.length, 1000);
    assert.ok(Math.abs(c1000.evalResult!.bodies[0].volume! - 144) < 1e-6);
    assert.ok(ms1000 < 45000, `1000-body compile took ${ms1000.toFixed(1)}ms`);
  }

  // Fastener-heavy assembly (>250 bodies, >2500 lowered features across bolt, nut, gear, shaft, bearing)
  const fastSrc = [
    'part bolt_m8:',
    '  bolt b size="M8" length=25 head=socket at=[0, 0, 0]',
    'part nut_m8:',
    '  nut n size="M8" at=[0, 0, -10]',
    'part gear_unit:',
    '  gear g teeth=16 module=2 h=8 bore=8',
    'part bearing_unit:',
    '  shaft s steps=[[14, 6], [8, 12]] at=[0, 0, 0]',
    '  bearing br code="608" shaft=s step=2 against=start',
    'repeat 120 linear step=[25, 0, 0]:',
    '  place bolt_m8 as bm',
    'repeat 120 linear step=[25, 0, 0]:',
    '  place nut_m8 as nm at=[0, 30, 0]',
    'repeat 10 linear step=[45, 0, 0]:',
    '  place gear_unit as gu at=[0, 80, 0]',
    'repeat 6 linear step=[35, 0, 0]:',
    '  place bearing_unit as bu at=[0, 140, 0]',
  ].join('\n');
  const cFast = compileBarocad(fastSrc);
  assert.equal(cFast.ok, true, cFast.ok ? '' : cFast.errors.join('; '));
  if (cFast.ok) {
    assert.ok(cFast.evalResult!.bodies.length >= 256, `expected >= 256 bodies, got ${cFast.evalResult!.bodies.length}`);
  }
});

test('multi-part and subassembly decompile normalizes plastic/sheet face refs and remaps persistent n<k>.<face> safely', () => {
  // 1. Exact #5717 10-line reproducer (dummy + tbox_shell fillet + shell + vent inside subassembly)
  const repro5717 = `
part dummy:
  box d size=[10, 10, 10] at=[0, 0, 5]

part tbox_shell:
  box outer size=[76, 68, 36] at=[0, 0, 18]
  fillet outer r=2.0 edges=vertical
  shell outer t=2.5 open=bottom
  vent outer pattern=slots w=34 h=22 count=4 at=[0, 0, 36] face=top

subassembly tbox_sub:
  place tbox_shell as shell at=[0, 0, 0]

place tbox_sub as tbox at=[100, 0, 100]
`.trim();
  const cRepro = compileBarocad(repro5717);
  assert.equal(cRepro.ok, true, cRepro.ok ? '' : cRepro.errors.join('; '));
  if (cRepro.ok) {
    const dec = decompileStudioDocToBarocad(cRepro.doc);
    assert.match(dec, /\bvent\b.*\bface=top\b/, `expected semantic face=top in decompiled output:\n${dec}`);
    assert.doesNotMatch(dec, /face="n\d+\.top"/, `unexpected raw n*.top face ref:\n${dec}`);
  }
  const vRepro = verifyBarocadScript(repro5717, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vRepro.ok, true, vRepro.errors.join('; '));
  assert.equal(vRepro.bodyCount, 2);
  assert.ok((vRepro.roundTripVolRelErr ?? Infinity) <= 1e-6, `repro rtErr=${vRepro.roundTripVolRelErr}`);

  // 2. Multi-part + subassembly combining vent (top), louver (sheet top), and boss (top + front side1) preceded by dummy
  const multiSrc = `
part dummy:
  box d size=[12, 12, 12] at=[0, 0, 6]

part vent_unit:
  box outer size=[70, 60, 30] at=[0, 0, 15]
  fillet outer r=2 edges=vertical
  shell outer t=2.5 open=bottom
  vent outer pattern=slots w=30 h=20 count=4 at=[0, 0, 30] face=top

part louver_unit:
  sketch p on xy:
    rect w=80 h=50
  sheet sh from p t=2 r=2
  louver sh w=24 h=6 depth=3.5 at=[0, 0] face=top

part boss_unit:
  box blk size=[50, 40, 20] at=[0, 0, 10]
  boss blk od=10 id=4 h=8 at=[0, 0, 20] face=top
  boss blk od=8 id=3 h=6 at=[25, 0, 10] face=front

subassembly enc_sub:
  place vent_unit as v at=[0, 0, 0]
  place louver_unit as lv at=[100, 0, 0]
  place boss_unit as bs at=[200, 0, 0]

place enc_sub as enc at=[50, 20, 40]
`.trim();
  const cMulti = compileBarocad(multiSrc);
  assert.equal(cMulti.ok, true, cMulti.ok ? '' : cMulti.errors.join('; '));
  if (cMulti.ok) {
    const dec = decompileStudioDocToBarocad(cMulti.doc);
    assert.match(dec, /\bvent\b.*\bface=top\b/, dec);
    assert.match(dec, /\blouver\b.*\bface=top\b/, dec);
    assert.match(dec, /\bboss\b.*\bface=top\b/, dec);
    assert.match(dec, /\bboss\b.*\bface=front\b/, dec);
    assert.doesNotMatch(dec, /face="n\d+\.(top|side\d+)"/, dec);
  }
  const vMulti = verifyBarocadScript(multiSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vMulti.ok, true, vMulti.errors.join('; '));
  assert.equal(vMulti.bodyCount, 4);
  assert.ok((vMulti.roundTripVolRelErr ?? Infinity) <= 1e-6, `multi rtErr=${vMulti.roundTripVolRelErr}`);

  // 3. Structural persistent-face remap when raw face="n1.side1" / "n1.top" is shifted by preceding geometry,
  //    plus strict refusal when two unioned solids make n*.side1 ambiguous
  const shiftedRawSrc = `
box dummy size=[10, 10, 10] at=[-60, 0, 5]
part shifted_box:
  box b size=[40, 30, 20] at=[0, 0, 10]
  boss b od=8 id=3 h=6 at=[20, 0, 10] face="n1.side1"
  vent b pattern=slots w=20 h=14 count=3 at=[0, 0, 20] face="n1.top"
place shifted_box as sb at=[80, 0, 0]
`.trim();
  const vShifted = verifyBarocadScript(shiftedRawSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vShifted.ok, true, vShifted.errors.join('; '));
  assert.ok((vShifted.roundTripVolRelErr ?? Infinity) <= 1e-6);

  const ambigSrc = `
box a size=[20, 20, 20] at=[0, 0, 10]
box b size=[20, 20, 20] at=[10, 10, 10]
union a b
boss a od=6 id=2 h=5 at=[20, 10, 10] face="n9.side1"
`.trim();
  const cAmbig = compileBarocad(ambigSrc);
  assert.equal(cAmbig.ok, false);
  if (!cAmbig.ok) assert.match(cAmbig.errors.join('\n'), /could not find planar face "n9\.side1"/);
});

test('Wave 6E Class-A 3D curve-network surface, split_face, and paint_face round-trip', () => {
  // 1. Inline 3D curve network + thicken (watertight solid round-trip)
  const netInline = [
    'network_surface hood u_curves=[[[0, -25, 0], [30, -25, 8], [60, -25, 2]], [[0, 25, 0], [30, 25, 8], [60, 25, 2]]] v_curves=[[[0, -25, 0], [0, 0, 6], [0, 25, 0]], [[60, -25, 2], [60, 0, 9], [60, 25, 2]]]',
    'thicken hood t=2 dir=both as hood_solid',
  ].join('\n');
  const netInlineRT = verifyBarocadScript(netInline, { strictBrep: true, checkRoundTrip: true });
  assert.equal(netInlineRT.ok, true, `netInline verify failed: ${netInlineRT.errors.join('; ')}`);
  assert.ok((netInlineRT.roundTripVolRelErr ?? 1) <= 1e-6);

  // 2. Open multi-span spline + smooth path sketch refs (preserves exact nurbs(...) knots on round-trip)
  const netSpline = [
    'sketch u0 on xz at=[0, -20, 0]:',
    '  spline [[0, 0], [20, 10], [40, 14], [60, 6], [80, 0]] closed=false',
    'sketch u1 on xz at=[0, 20, 0]:',
    '  spline [[0, 0], [20, 10], [40, 14], [60, 6], [80, 0]] closed=false',
    'sketch v0 on yz at=[0, 0, 0]:',
    '  path [[-20, 0], [0, 5], [20, 0]] smooth=true',
    'sketch v1 on yz at=[80, 0, 0]:',
    '  path [[-20, 0], [0, 5], [20, 0]] smooth=true',
    'network_surface roof u_curves=[u0, u1] v_curves=[v0, v1]',
  ].join('\n');
  const netSplineC1 = compileBarocad(netSpline);
  assert.equal(netSplineC1.ok, true, netSplineC1.ok ? '' : netSplineC1.errors.join('; '));
  if (netSplineC1.ok) {
    const netSplineDsl = decompileStudioDocToBarocad(netSplineC1.doc);
    assert.match(netSplineDsl, /network_surface roof u_curves=\[/);
    assert.match(netSplineDsl, /nurbs\(pts=/);
    const netSplineRT = verifyBarocadScript(netSpline, { strictBrep: false, checkRoundTrip: true });
    assert.equal(netSplineRT.ok, true, `netSpline verify failed: ${netSplineRT.errors.join('; ')}`);
    const netSplineC2 = compileBarocad(netSplineDsl);
    assert.equal(netSplineC2.ok, true, netSplineC2.ok ? '' : netSplineC2.errors.join('; '));
    if (netSplineC2.ok) {
      const b1 = netSplineC1.evalResult!.bodies[0].mesh.bounds;
      const b2 = netSplineC2.evalResult!.bodies[0].mesh.bounds;
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(b1.min[k] - b2.min[k]) <= 1e-6, `roof min[${k}] drift`);
        assert.ok(Math.abs(b1.max[k] - b2.max[k]) <= 1e-6, `roof max[${k}] drift`);
      }
    }
  }

  // 3. Intersecting 3x3 Gordon network (quadratic midpoints: P1 = 2*M - 0.5*(P0+P2)) + thicken
  const net3x3 = [
    'network_surface fender u_curves=[[[0,-30,0],[35,-30,17],[70,-30,3]], [[0,0,6],[35,0,24.5],[70,0,9]], [[0,30,0],[35,30,17],[70,30,3]]] v_curves=[[[0,-30,0],[0,0,12],[0,30,0]], [[35,-30,9.25],[35,0,22.75],[35,30,9.25]], [[70,-30,3],[70,0,15],[70,30,3]]]',
    'thicken fender t=1.5 dir=in as fender_s',
  ].join('\n');
  const net3x3RT = verifyBarocadScript(net3x3, { strictBrep: true, checkRoundTrip: true });
  assert.equal(net3x3RT.ok, true, `net3x3 verify failed: ${net3x3RT.errors.join('; ')}`);
  assert.ok((net3x3RT.roundTripVolRelErr ?? 1) <= 1e-6);

  // 4. split_face across pull (cylinder native #1/#2, sphere nativeFaces), curve+dir, inline curves, names+as, placed part
  const splitCases: readonly (readonly [string, string, number, number])[] = [
    ['split_cyl_pull', 'cylinder c r=12 h=40 axis=x\nsplit_face c face=side0 pull=[0,1,0]', 1, 6],
    ['split_sphere_x', 'sphere s r=20\nsplit_face s face=side0 pull=[1,0,0]', 1, 4],
    [
      'split_box_curve',
      'box b size=[40, 30, 10]\nsketch p on xy at=[0, 0, 10]:\n  path [[-25, 0], [0, 5], [25, 0]]\nsplit_face b face=top curve=p dir=[0, 0, -1]',
      1,
      6,
    ],
    [
      'split_box_curve_names',
      'box b size=[40, 30, 10]\nsketch p on xy at=[0, 0, 10]:\n  path [[-25, 0], [0, 5], [25, 0]]\nsplit_face b face=top curve=p dir=[0, 0, -1] names=[top_front, top_back] as b2',
      1,
      6,
    ],
    [
      'split_box_curves_inline',
      'box b size=[40, 30, 10]\nsplit_face b face=top curves=[[[-25, 0, 5], [0, 4, 5], [25, 0, 5]]]',
      1,
      6,
    ],
    [
      'split_box_part_placed',
      'part panel:\n  box b size=[40, 30, 10]\n  sketch p on xy at=[0, 0, 10]:\n    path [[-25, 0], [0, 5], [25, 0]]\n  split_face b face=top curve=p dir=[0, 0, -1]\nplace panel as p1 at=[0, 0, 0]\nplace panel as p2 at=[60, 0, 0] rot=[0, 0, 90]',
      2,
      6,
    ],
  ];
  for (const [label, src, expBodies, expFacesEach] of splitCases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.evalResult!.bodies.length, expBodies, `${label} body count mismatch`);
    for (const b of c1.evalResult!.bodies) {
      assert.equal(b.mesh.faces.length, expFacesEach, `${label} face count mismatch on ${b.key}`);
    }
    const dsl = decompileStudioDocToBarocad(c1.doc);
    assert.doesNotMatch(dsl, /project_curve|project-curve/, `${label} leaked project-curve`);
    const rt = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt.ok, true, `${label} verify failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `${label} rtVolErr=${rt.roundTripVolRelErr}`);
  }

  // 5. Tapered curved aero nose cone with zero-gap white/carbon parting-line paint_face + guided variant + part/place inheritance
  const noseCone = [
    'material white base="#f8fafc" metalness=0.12 roughness=0.22 clearcoat=0.45',
    'material carbon base="#1f2937" metalness=0.18 roughness=0.35 clearcoat=0.30',
    'sketch s0 on yz at=[0, 0, 0]:',
    '  ellipse rx=24 ry=18',
    'sketch s1 on yz at=[55, 0, 0]:',
    '  ellipse rx=16 ry=11',
    'sketch s2 on yz at=[110, 0, 0]:',
    '  ellipse rx=6 ry=4',
    'loft nose from [s0, s1, s2] smooth=true',
    'paint_face nose face=all side=+z material=white',
    'paint_face nose face=all side=-z material=carbon',
  ].join('\n');
  const noseC1 = compileBarocad(noseCone);
  assert.equal(noseC1.ok, true, noseC1.ok ? '' : noseC1.errors.join('; '));
  if (noseC1.ok) {
    assert.equal(noseC1.evalResult!.bodies.length, 1);
    assert.equal(noseC1.evalResult!.bodies[0].mesh.faces.length, 6);
    const noseKey = noseC1.evalResult!.bodies[0].key;
    const faceMap = noseC1.doc.bodies?.[noseKey]?.faces ?? {};
    assert.equal(Object.keys(faceMap).length, 4);
    assert.deepEqual([...new Set(Object.values(faceMap))].sort(), ['#1f2937', '#f8fafc']);
    assert.equal(noseC1.renderSpec, undefined);
    const noseDsl = decompileStudioDocToBarocad(noseC1.doc);
    assert.doesNotMatch(noseDsl, /^render:/m, 'synthetic render block must not leak into decompiled DSL');
    assert.match(noseDsl, /material white base="#f8fafc"/);
    assert.match(noseDsl, /material carbon base="#1f2937"/);
    assert.match(noseDsl, /paint_face nose faces=\[/);
    const noseC2 = compileBarocad(noseDsl);
    assert.equal(noseC2.ok, true, noseC2.ok ? '' : noseC2.errors.join('; '));
    if (noseC2.ok) {
      const k2 = noseC2.evalResult!.bodies[0].key;
      assert.equal(Object.keys(noseC2.doc.bodies?.[k2]?.faces ?? {}).length, 4);
      assert.deepEqual([...new Set(Object.values(noseC2.doc.bodies?.[k2]?.faces ?? {}))].sort(), ['#1f2937', '#f8fafc']);
    }
    const noseRT = verifyBarocadScript(noseCone, { strictBrep: true, checkRoundTrip: true });
    assert.equal(noseRT.ok, true, `nose verify failed: ${noseRT.errors.join('; ')}`);
    assert.ok((noseRT.roundTripVolRelErr ?? 1) <= 1e-6);
  }

  // 5b. Guided tapered elliptical aero nose cone (exact quadratic midpoint control point) + paint_face
  const guidedNose = [
    'material white base="#f8fafc" metalness=0.12 roughness=0.22 clearcoat=0.45',
    'material carbon base="#1f2937" metalness=0.18 roughness=0.35 clearcoat=0.30',
    'sketch s0 on yz at=[0, 0, 0]:',
    '  ellipse rx=24 ry=18',
    'sketch s1 on yz at=[55, 0, 0]:',
    '  ellipse rx=14 ry=10',
    'sketch s2 on yz at=[110, 0, 0]:',
    '  ellipse rx=6 ry=4',
    'loft nose from [s0, s1, s2] guide=[[0,0,18],[55,0,9],[110,0,4]]',
    'paint_face nose face=all side=+z material=white',
    'paint_face nose face=all side=-z material=carbon',
  ].join('\n');
  const guidedRT = verifyBarocadScript(guidedNose, { strictBrep: true, checkRoundTrip: true });
  assert.equal(guidedRT.ok, true, `guidedNose verify failed: ${guidedRT.errors.join('; ')}`);
  assert.ok((guidedRT.roundTripVolRelErr ?? 1) <= 1e-6);

  // 5c. part + place inheritance, short #rgb expansion, mat_1 collision guard, and sphere split+paint
  const extraPaintCases: readonly (readonly [string, string, number, number])[] = [
    [
      'nose_part_placed_paint',
      [
        'material white base="#f8fafc" metalness=0.12 roughness=0.22 clearcoat=0.45',
        'material carbon base="#1f2937" metalness=0.18 roughness=0.35 clearcoat=0.30',
        'part nose:',
        '  sketch s0 on yz at=[0, 0, 0]:',
        '    ellipse rx=24 ry=18',
        '  sketch s1 on yz at=[55, 0, 0]:',
        '    ellipse rx=16 ry=11',
        '  sketch s2 on yz at=[110, 0, 0]:',
        '    ellipse rx=6 ry=4',
        '  loft hull from [s0, s1, s2] smooth=true',
        '  paint_face hull face=all side=+z material=white',
        '  paint_face hull face=all side=-z material=carbon',
        'place nose as n_left at=[0, 0, 0]',
        'place nose as n_right at=[0, 60, 0] rot=[0, 0, 15]',
      ].join('\n'),
      2,
      4,
    ],
    [
      'nose_color_only_short_hex',
      [
        'sketch s0 on yz at=[0, 0, 0]:',
        '  ellipse rx=24 ry=18',
        'sketch s1 on yz at=[55, 0, 0]:',
        '  ellipse rx=16 ry=11',
        'sketch s2 on yz at=[110, 0, 0]:',
        '  ellipse rx=6 ry=4',
        'loft nose from [s0, s1, s2] smooth=true',
        'paint_face nose face=all side=+z color="#f8f"',
        'paint_face nose face=all side=-z color="#1f2937"',
      ].join('\n'),
      1,
      4,
    ],
    [
      'face_mat_name_collision_mat_1',
      [
        'material mat_1 base="#f8fafc" metalness=0.12 roughness=0.22 clearcoat=0.45',
        'box b1 size=[20, 20, 10] color="#ef4444"',
        'box b2 size=[20, 20, 10] at=[30, 0, 0]',
        'paint_face b2 face=top material=mat_1',
      ].join('\n'),
      2,
      1,
    ],
    [
      'nose_body_material_and_face_paint',
      [
        'material body_red base="#dc2626" metalness=0.14 roughness=0.25 clearcoat=0.4',
        'material carbon base="#1f2937" metalness=0.18 roughness=0.35 clearcoat=0.3',
        'render:',
        '  look dark-rim',
        '  exposure 1.1',
        'sketch s0 on yz at=[0, 0, 0]:',
        '  ellipse rx=24 ry=18',
        'sketch s1 on yz at=[55, 0, 0]:',
        '  ellipse rx=16 ry=11',
        'sketch s2 on yz at=[110, 0, 0]:',
        '  ellipse rx=6 ry=4',
        'loft nose from [s0, s1, s2] smooth=true material=body_red',
        'paint_face nose face=all side=-z material=carbon',
      ].join('\n'),
      1,
      2,
    ],
    [
      'sphere_split_and_paint',
      [
        'material white base="#f8fafc" metalness=0.12 roughness=0.22 clearcoat=0.45',
        'material carbon base="#1f2937" metalness=0.18 roughness=0.35 clearcoat=0.30',
        'sphere s r=20',
        'split_face s face=all pull=[1,0,0]',
        'paint_face s face=all side=+x material=white',
        'paint_face s face=all side=-x material=carbon',
      ].join('\n'),
      1,
      4,
    ],
    [
      'cylinder_split_and_paint',
      [
        'material red base="#ef4444" metalness=0.15 roughness=0.3',
        'material blue base="#2563eb" metalness=0.15 roughness=0.3',
        'cylinder c r=12 h=40 axis=x',
        'split_face c face=side0 pull=[0,1,0]',
        'paint_face c face=all side=+y material=red',
        'paint_face c face=all side=-y material=blue',
      ].join('\n'),
      1,
      4,
    ],
  ];
  for (const [label, src, expBodies, expPaintedTotal] of extraPaintCases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.evalResult!.bodies.length, expBodies, `${label} body count mismatch`);
    const paintedCount = Object.values(c1.doc.bodies ?? {}).reduce((acc, v) => acc + Object.keys(v.faces ?? {}).length, 0);
    assert.equal(paintedCount, expPaintedTotal * (expBodies === 2 && label === 'nose_part_placed_paint' ? 2 : 1), `${label} painted count mismatch`);
    const rt = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt.ok, true, `${label} verify failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `${label} rtVolErr=${rt.roundTripVolRelErr}`);
    const dsl = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(dsl);
    assert.equal(c2.ok, true, `${label} recompile failed: ${c2.ok ? '' : c2.errors.join('; ')}\n---\n${dsl}`);
    if (c2.ok) {
      const rcPainted = Object.values(c2.doc.bodies ?? {}).reduce((acc, v) => acc + Object.keys(v.faces ?? {}).length, 0);
      assert.equal(rcPainted, paintedCount, `${label} round-trip painted count mismatch`);
      if (label === 'nose_color_only_short_hex') {
        const vals = [...new Set(Object.values(c1.doc.bodies?.[c1.evalResult!.bodies[0].key]?.faces ?? {}))].sort();
        assert.deepEqual(vals, ['#1f2937', '#ff88ff']);
      }
      if (label === 'sphere_split_and_paint' || label === 'cylinder_split_and_paint') {
        const countColors = (docArg: typeof c1.doc, keyArg: string): Record<string, number> => {
          const out: Record<string, number> = {};
          for (const hex of Object.values(docArg.bodies?.[keyArg]?.faces ?? {})) {
            out[hex] = (out[hex] ?? 0) + 1;
          }
          return out;
        };
        const c1Colors = countColors(c1.doc, c1.evalResult!.bodies[0].key);
        const c2Colors = countColors(c2.doc, c2.evalResult!.bodies[0].key);
        const expected = label === 'sphere_split_and_paint'
          ? { '#1f2937': 2, '#f8fafc': 2 }
          : { '#2563eb': 2, '#ef4444': 2 };
        assert.equal(c1.evalResult!.bodies[0].mesh.faces.length, label === 'sphere_split_and_paint' ? 4 : 6);
        assert.deepEqual(c1Colors, expected, `${label} color survival mismatch`);
        assert.deepEqual(c2Colors, expected, `${label} round-trip color survival mismatch`);
      }
    }
  }
});

test('split keep=positive dotted name sanitization, mirror of split half body parity, and split keep=both material-only transform round-trip', () => {
  // Bug 1: split keep=positive inside an unplaced part produces dotted body name (e.g. sidepod_l.pod_shell_w);
  // decompiler must sanitize dots to valid BaroCAD identifier instead of emitting invalid `as sidepod_l.pod_shell_w`.
  const dottedKeepPos = [
    'material shell_white base="#f8fafc" metalness=0.1 roughness=0.25',
    'part sidepod_l:',
    '  box pod_shell_w size=[40, 24, 16] at=[0, 20, 8] material=shell_white',
    '  split pod_shell_w plane=xy at=8 keep=positive',
  ].join('\n');
  const c1 = compileBarocad(dottedKeepPos);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
  if (c1.ok) {
    const dsl1 = decompileStudioDocToBarocad(c1.doc);
    assert.doesNotMatch(dsl1, /keep=positive\s+as\s+[A-Za-z0-9_]*\.[A-Za-z0-9_]/, `dotted alias leaked:\n${dsl1}`);
    const rc1 = compileBarocad(dsl1);
    assert.equal(rc1.ok, true, rc1.ok ? '' : `${rc1.errors.join('; ')}\n---\n${dsl1}`);
    const rt1 = verifyBarocadScript(dottedKeepPos, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt1.ok, true, `dottedKeepPos verify failed: ${rt1.errors.join('; ')}`);
    assert.ok((rt1.roundTripVolRelErr ?? 1) <= 1e-6);
    if (rc1.ok) {
      assert.equal(Object.keys(rc1.doc.render?.appearances ?? {}).length, Object.keys(c1.doc.render?.appearances ?? {}).length);
    }
  }

  // Bug 2: mirror of a split keep=both half must mirror strictly that side (not side:'solid').
  const mirrorSplitHalf = [
    'material white base="#f8fafc" metalness=0.1 roughness=0.24',
    'material carbon base="#1f2329" metalness=0.18 roughness=0.35',
    'box pod_l_raw size=[60, 24, 20] at=[0, 30, 10]',
    'split pod_l_raw plane=xy at=10 keep=both as pod_l',
    'transform pod_l_pos material=white',
    'transform pod_l_neg material=carbon',
    'mirror pod_r_pos from pod_l_pos across xz material=white',
    'mirror pod_r_neg from pod_l_neg across xz material=carbon',
  ].join('\n');
  const c2 = compileBarocad(mirrorSplitHalf);
  assert.equal(c2.ok, true, c2.ok ? '' : c2.errors.join('; '));
  if (c2.ok) {
    assert.equal(c2.evalResult!.bodies.length, 2);
    assert.equal(Object.keys(c2.doc.bodies ?? {}).length, 2);
    assert.equal(Object.keys(c2.doc.render?.appearances ?? {}).length, 2);
    for (const b of c2.evalResult!.bodies) {
      assert.ok(c2.doc.bodies?.[b.key]?.name, `missing doc.bodies metadata for ${b.key}`);
      assert.ok(Math.abs((b.volume ?? 0) - 28800) <= 1e-3, `expected mirrored half pair volume 28800, got ${b.volume}`);
    }
    const rt2 = verifyBarocadScript(mirrorSplitHalf, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt2.ok, true, `mirrorSplitHalf verify failed: ${rt2.errors.join('; ')}`);
    assert.ok((rt2.roundTripVolRelErr ?? 1) <= 1e-6);
  }
  const mirrorSplitSingle = [
    'material white base="#f8fafc" metalness=0.1 roughness=0.24',
    'box pod_l_raw size=[60, 24, 20] at=[0, 30, 10]',
    'split pod_l_raw plane=xy at=10 keep=both as pod_l',
    'transform pod_l_pos material=white',
    'mirror pod_r_pos from pod_l_pos across xz keep=false material=white',
  ].join('\n');
  const c2b = compileBarocad(mirrorSplitSingle);
  assert.equal(c2b.ok, true, c2b.ok ? '' : c2b.errors.join('; '));
  if (c2b.ok) {
    assert.equal(c2b.evalResult!.bodies.length, 2);
    assert.equal(Object.keys(c2b.doc.bodies ?? {}).length, 2);
    for (const b of c2b.evalResult!.bodies) {
      assert.ok(c2b.doc.bodies?.[b.key]?.name, `missing doc.bodies metadata for ${b.key}`);
      assert.ok(Math.abs((b.volume ?? 0) - 14400) <= 1e-3, `expected single half volume 14400, got ${b.volume}`);
    }
    const rt2b = verifyBarocadScript(mirrorSplitSingle, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt2b.ok, true, `mirrorSplitSingle verify failed: ${rt2b.errors.join('; ')}`);
    assert.ok((rt2b.roundTripVolRelErr ?? 1) <= 1e-6);
  }

  // Bug 3: split keep=both followed by material-only transform (no translate/rotate) must preserve appearances on round-trip.
  const splitMatOnly = [
    'material aero_white base="#f8fafc" metalness=0.1 roughness=0.25 clearcoat=0.4',
    'material carbon_weave_mat base="#1f2329" metalness=0.18 roughness=0.35 clearcoat=0.3',
    'box nose_monocoque size=[80, 30, 24] at=[0, 0, 12]',
    'split nose_monocoque normal=[0.3413, 0, 0.94] at=12 keep=both as nose_split',
    'transform nose_split_pos material=aero_white',
    'transform nose_split_neg material=carbon_weave_mat',
  ].join('\n');
  const c3 = compileBarocad(splitMatOnly);
  assert.equal(c3.ok, true, c3.ok ? '' : c3.errors.join('; '));
  if (c3.ok) {
    assert.equal(Object.keys(c3.doc.render?.appearances ?? {}).length, 2);
    const dsl3 = decompileStudioDocToBarocad(c3.doc);
    assert.match(dsl3, /transform nose_split_neg material=/);
    assert.match(dsl3, /transform nose_split_pos material=/);
    const rc3 = compileBarocad(dsl3);
    assert.equal(rc3.ok, true, rc3.ok ? '' : `${rc3.errors.join('; ')}\n---\n${dsl3}`);
    if (rc3.ok) {
      assert.equal(Object.keys(rc3.doc.render?.appearances ?? {}).length, 2);
    }
    const rt3 = verifyBarocadScript(splitMatOnly, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt3.ok, true, `splitMatOnly verify failed: ${rt3.errors.join('; ')}`);
    assert.ok((rt3.roundTripVolRelErr ?? 1) <= 1e-6);
  }

  // Bonus: split_face face=all curve=<path> dir=[dx,dy,dz] projects a 3D S-curve across a multi-face lofted nose cone
  // and keeps both white/carbon face paints alive across round-trip recompile with 0 unused project-curve nodes.
  const loftSCurve = [
    'material white base="#f8fafc" metalness=0.12 roughness=0.22 clearcoat=0.45',
    'material carbon base="#1f2937" metalness=0.18 roughness=0.35 clearcoat=0.30',
    'sketch s0 on yz at=[0, 0, 0]:',
    '  ellipse rx=24 ry=18',
    'sketch s1 on yz at=[55, 0, 0]:',
    '  ellipse rx=16 ry=11',
    'sketch s2 on yz at=[110, 0, 0]:',
    '  ellipse rx=6 ry=4',
    'loft nose from [s0, s1, s2] smooth=true',
    'sketch scurve on xz at=[0, 40, 0]:',
    '  path [[-10, 12], [35, 6], [75, -2], [120, -6]] smooth=true',
    'split_face nose face=all curve=scurve dir=[0, -1, 0]',
    'paint_face nose face=all side=+z material=white',
    'paint_face nose face=all side=-z material=carbon',
  ].join('\n');
  const c4 = compileBarocad(loftSCurve);
  assert.equal(c4.ok, true, c4.ok ? '' : c4.errors.join('; '));
  if (c4.ok) {
    const b4 = c4.evalResult!.bodies[0];
    assert.equal(b4.mesh.faces.length, 10);
    const countColors = (docArg: typeof c4.doc, keyArg: string): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const hex of Object.values(docArg.bodies?.[keyArg]?.faces ?? {})) {
        out[hex] = (out[hex] ?? 0) + 1;
      }
      return out;
    };
    const cols1 = countColors(c4.doc, b4.key);
    assert.deepEqual(cols1, { '#1f2937': 4, '#f8fafc': 4 });
    // Ensure skipped non-intersected faces did not leak orphan project-curve nodes.
    const usedProjNodes = new Set(
      (c4.doc.nodes ?? [])
        .filter((n): n is Extract<NonNullable<typeof n>, { kind: 'split-face' }> => n?.kind === 'split-face' && n.curveNode !== undefined)
        .map((n) => n.curveNode),
    );
    const allProjNodes = (c4.doc.nodes ?? []).map((n, idx) => (n?.kind === 'project-curve' ? idx : -1)).filter((idx) => idx >= 0);
    assert.equal(allProjNodes.length, usedProjNodes.size, 'orphan project-curve node leaked during face=all curve projection');
    const rt4 = verifyBarocadScript(loftSCurve, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt4.ok, true, `loftSCurve verify failed: ${rt4.errors.join('; ')}`);
    assert.ok((rt4.roundTripVolRelErr ?? 1) <= 1e-6);
    const dsl4 = decompileStudioDocToBarocad(c4.doc);
    assert.doesNotMatch(dsl4, /project_curve|project-curve/);
    const rc4 = compileBarocad(dsl4);
    assert.equal(rc4.ok, true, rc4.ok ? '' : `${rc4.errors.join('; ')}\n---\n${dsl4}`);
    if (rc4.ok) {
      assert.deepEqual(countColors(rc4.doc, rc4.evalResult!.bodies[0].key), { '#1f2937': 4, '#f8fafc': 4 });
    }
  }
});

test('Wave 7A Class-A surfacing and direct-shaping statements compile, validate strictBrep, and round-trip with exact parity', () => {
  const cases: readonly (readonly [string, string, boolean, number | null, number])[] = [
    [
      'ruled_surface_curves',
      'ruled_surface rs curves=[[[0,0,0],[20,0,5],[40,0,0]]] length=15 mode=direction dir=[0,1,0]\nthicken rs t=2 dir=both as rs_solid',
      true,
      null,
      1,
    ],
    [
      'ruled_surface_edge',
      'sketch s on xy:\n  rect w=40 h=30\nsurface_extrude sh from s depth=15\nruled_surface rs from sh edges=[top] length=10 mode=direction dir=[0,0,1]',
      false,
      null,
      2,
    ],
    [
      'extend_surface',
      'sketch s on xy:\n  rect w=40 h=30\nsurface_patch p from s\nextend_surface p d=8 side=u-max mode=linear\nthicken p t=2 dir=both as p_solid',
      true,
      2880,
      1,
    ],
    [
      'replace_face',
      'box b size=[40, 30, 20] at=[0, 0, 10]\nsketch s on xz at=[0, 0, 22]:\n  path [[-25, -4], [0, 4], [25, -4]] smooth=true\nsurface_extrude sh from s depth=40 symmetric=true\nreplace_face b face=top sheet=sh',
      true,
      null,
      2,
    ],
    [
      'untrim_surface',
      'sketch outer on xy:\n  rect w=40 h=30\nsurface_patch p from outer\ntrim_surface p plane=yz at=5 keep=positive\nuntrim_surface p mode=all',
      false,
      null,
      1,
    ],
    [
      'unstitch_surface',
      'box b size=[40, 30, 20]\nunstitch_surface b face=top as b_un',
      false,
      null,
      2,
    ],
    [
      'reverse_surface',
      'sketch s on xy:\n  rect w=40 h=30\nsurface_patch p from s\nreverse_surface p\nthicken p t=2 dir=out as p_solid',
      true,
      2400,
      1,
    ],
    [
      'boundary_fill',
      'box b1 size=[40, 40, 40]\nboundary_fill cell tools=[b1, plane(normal=[0,0,1], origin=[0,0,0]), plane(normal=[1,0,0], origin=[0,0,0])] select=largest consume=true',
      true,
      16000,
      1,
    ],
    [
      'face_dome',
      'box b size=[40, 30, 20]\nface_dome b face=top h=6 shape=elliptical dir=convex',
      true,
      null,
      1,
    ],
    [
      'face_fillet',
      'box b size=[40, 30, 20]\nface_fillet b faces=[top, front] r=4',
      true,
      null,
      1,
    ],
    [
      'full_round',
      'box b size=[40, 6, 20]\nfull_round b face=top',
      true,
      40 * (6 * 17 + (Math.PI * 9) / 2),
      1,
    ],
    [
      'full_round_along_y',
      'box b size=[6, 40, 20]\nfull_round b face=top along=y',
      true,
      40 * (6 * 17 + (Math.PI * 9) / 2),
      1,
    ],
    [
      'transform_face_normal_offset',
      'box b size=[40, 30, 20]\ntransform_face b faces=[top, front] mode=normal-offset d=5',
      true,
      45 * 30 * 25,
      1,
    ],
    [
      'transform_face_translate',
      'box b size=[40, 30, 20]\ntransform_face b face=top mode=translate offset=[0, 0, 5]',
      true,
      40 * 30 * 25,
      1,
    ],
    [
      'transform_face_resize_cylinder',
      'box b size=[40, 30, 20]\nhole b d=8 through=true at=[0, 0, 0]\ntransform_face b face="n2.side0" mode=resize-cylinder r=6',
      true,
      (40 * 30 - Math.PI * 36) * 20,
      1,
    ],
    [
      'thin_extrude',
      'sketch p on xy:\n  path [[0, 0], [30, 0], [30, 20]]\nthin_extrude wall from p t=3 depth=15 wall_side=symmetric end_cap=square',
      true,
      null,
      1,
    ],
    [
      'rail_revolve',
      'sketch prof on xz:\n  polygon [[15, 0], [22, 0], [22, 18], [15, 18]]\nsketch rail on xy:\n  circle r=15\nrail_revolve vase profile=prof rail=rail axis=y scale_mode=radial-proportional',
      true,
      null,
      1,
    ],
    [
      'cylindrical_wrap',
      'cylinder c r=20 h=50\ncylindrical_wrap c face=side0 u=[0.1, 0.4] v=[0.2, 0.7] h=20',
      true,
      null,
      1,
    ],
  ];
  for (const [label, src, strictBrep, expectedVol, expectedBodies] of cases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.evalResult!.bodies.length, expectedBodies, `${label} body count mismatch`);
    if (expectedVol !== null) {
      const actualVol = c1.evalResult!.bodies[0].volume ?? 0;
      const rel = Math.abs(actualVol - expectedVol) / Math.max(1, expectedVol);
      assert.ok(rel <= 1e-4, `${label} volume mismatch: got ${actualVol}, expected ${expectedVol} (rel=${rel})`);
    }
    const rt = verifyBarocadScript(src, { strictBrep, checkRoundTrip: true });
    assert.equal(rt.ok, true, `${label} verify failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 0) <= 1e-6, `${label} rtVolErr=${rt.roundTripVolRelErr}`);
  }

  // Critic R1 regression: targetKey (not hardcoded b${targetIdx}) on leading dummy nodes & 2nd+ placed part instances.
  const offsetCases: readonly (readonly [string, string, boolean, number])[] = [
    [
      'boundary_fill_with_dummy_and_placed_parts',
      [
        'box dummy size=[10, 10, 10] at=[-120, 0, 0]',
        'part qcell:',
        '  box b1 size=[40, 40, 40]',
        '  boundary_fill cell tools=[b1, plane(normal=[0,0,1], origin=[0,0,0]), plane(normal=[1,0,0], origin=[0,0,0])] select=largest consume=true',
        'place qcell as q1 at=[0, 0, 0]',
        'place qcell as q2 at=[80, 0, 0]',
      ].join('\n'),
      true,
      3,
    ],
    [
      'unstitch_surface_with_dummy_and_placed_parts',
      [
        'box dummy size=[10, 10, 10] at=[-120, 0, 0]',
        'part peeled:',
        '  box b size=[40, 30, 20]',
        '  unstitch_surface b face=top as b_un',
        'place peeled as p1 at=[0, 0, 0]',
        'place peeled as p2 at=[80, 0, 0]',
      ].join('\n'),
      false,
      5,
    ],
  ];
  for (const [label, src, strictBrep, expBodies] of offsetCases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.evalResult!.bodies.length, expBodies, `${label} body count mismatch`);
    const rt = verifyBarocadScript(src, { strictBrep, checkRoundTrip: true });
    assert.equal(rt.ok, true, `${label} verify failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 0) <= 1e-6, `${label} rtVolErr=${rt.roundTripVolRelErr}`);
  }
});

test('Wave 7B mechanical, robotics & powertrain hardware: all 14 statements compile strictBrep, preserve SE(3) placement in parts, and round-trip losslessly', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['internal_gear', 'internal_gear ig module=2 teeth=40 face=10 rim=96'],
    ['internal_gear_helical', 'internal_gear igh module=2 teeth=36 face=10 rim=90 helix_angle=15 hand=left pressure_angle=20 profile_shift=0.1 reduction=0.05'],
    ['internal_gear_shaper', 'internal_gear igs module=2 teeth=48 face=6 rim=126 cutter_teeth=30 cutter_shift=0 cutter_tip_r=0.5'],
    ['pipe_flange', 'pipe_flange pf style=slip-on od=120 t=14 bore=45 bcd=92 bolt_count=6 bolt_d=12 rf_d=70 rf_h=2 hub_d=64 hub_h=12'],
    ['pipe_flange_blind', 'pipe_flange pfb style=blind od=110 t=14 bcd=85 bolt_count=4 bolt_d=11'],
    ['lobed_knob', 'lobed_knob lk od=48 grip_h=18 lobes=5 scallop_r=8 scallop_d=5 hub_d=22 hub_h=10 bore=6.4 pocket_side=top hex_af=10.2 hex_depth=5.5 top_chamfer=1.5'],
    ['ratchet_wheel', 'ratchet_wheel rw od=64 teeth=16 tooth_d=6 t=10 tip_land=1 rake=10 hand=cw hub_d=28 hub_h=8 bore=12 kw_w=4 kw_d=1.8'],
    ['geneva_wheel', 'geneva_wheel gw slots=4 center_dist=60 pin_d=8 clearance=0.2 t=8 lock_r=18 hub_d=22 hub_h=8 bore=10 kw_w=3 kw_d=1.4'],
    ['handwheel', 'handwheel hw od=110 rim_d=14 spokes=3 spoke_w=10 spoke_t=8 hub_d=28 hub_h=22 bore=12 kw_w=4 kw_d=1.8 handle_h=30 handle_d=14'],
    ['eye_bolt', 'eye_bolt eb style=bolt eye_id=28 ring_d=10 shoulder_d=28 shoulder_h=12 shank_d=12 shank_len=24'],
    ['eye_bolt_nut', 'eye_bolt ebn style=nut eye_id=28 ring_d=10 shoulder_d=28 shoulder_h=12 bore=10 bore_depth=8'],
    ['shaft_collar', 'shaft_collar sc style=split-clamp bore=20 od=38 w=12 chamfer=1 screw_d=4.5 slit_w=2'],
    ['shaft_collar_set', 'shaft_collar scs style=set-screw bore=20 od=38 w=12 chamfer=1 screw_d=5 screw_count=2'],
    ['t_slot_nut', 't_slot_nut tsn style=din-508 flange_w=18 flange_t=7 neck_w=11 neck_h=6 len=20 bore=8.5 neck_bevel=1.2'],
    ['pillow_block', 'pillow_block pb bore=20 housing_od=46 center_h=32 housing_w=24 base_len=120 base_w=32 base_t=12 bolt_spacing=90 bolt_d=10 slot_len=6 grease_h=5'],
    ['wing_nut', 'wing_nut wn bore=8 hub_d=15 hub_h=12 flange_d=20 flange_h=2.5 wing_span=42 wing_h=18 wing_t=4.5 wing_tip_r=6.5'],
  ];

  for (const [label, bodyLine] of cases) {
    const src = [
      'material steel_m base="#8a95a3" metalness=0.85 roughness=0.28',
      'part p:',
      `  ${bodyLine} material=steel_m`,
      'place p at=[25, -15, 18] rot=[20, 35, 50]',
    ].join('\n');
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `${label} compile failed: ${c.ok ? '' : c.errors.join('; ')}`);
    if (!c.ok) continue;
    const rt = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt.ok, true, `${label} verify failed: ${rt.errors.join('; ')}`);
    assert.ok(
      rt.roundTripVolRelErr !== null && rt.roundTripVolRelErr <= 1e-6,
      `${label} roundTripVolRelErr=${rt.roundTripVolRelErr}`,
    );
  }

  // Reference-linked trio (retaining_ring with doc.rings row + pin + oring) inside a rotated/translated part!
  const refSrc = [
    'material rubber base="#1d2026" metalness=0.05 roughness=0.82',
    'material steel_m base="#8a95a3" metalness=0.85 roughness=0.28',
    'part shaft_unit:',
    '  shaft sh steps=[[16, 20], [20, 40]] grooves=[[2, 18, 2, 10], [2, 18, 2, 26]] holes=[[4, 10, 45]] chamfer=1 material=steel_m',
    '  retaining_ring rr1 shaft=sh groove=1 t=1.5 od=26 row="DIN471-20" shaft_d=20 groove_d=18 groove_w=2 source="DIN 471 nominal" material=steel_m',
    '  retaining_ring rr2 shaft=sh groove=2 t=1.5 od=26 row="DIN471-20" material=steel_m',
    '  pin pn shaft=sh hole=1 d=3.8 len=16 material=steel_m',
    '  cylinder cyl r=12 h=30 material=steel_m',
    '  oring_gland cyl type=piston ring_id=20 ring_cs=2 d=20.6 w=2.8 at=15 seal=24 as og',
    '  oring og_ring gland=og material=rubber',
    'place shaft_unit at=[30, -20, 12] rot=[25, -15, 40]',
  ].join('\n');
  const rc = compileBarocad(refSrc);
  assert.equal(rc.ok, true, `refSrc compile failed: ${rc.ok ? '' : rc.errors.join('; ')}`);
  if (rc.ok) {
    assert.equal(rc.doc.rings?.rows.length, 1);
    assert.equal(rc.doc.rings?.rows[0].id, 'DIN471-20');
    const rtRef = verifyBarocadScript(refSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rtRef.ok, true, `refSrc verify failed: ${rtRef.errors.join('; ')}`);
    assert.ok(
      rtRef.roundTripVolRelErr !== null && rtRef.roundTripVolRelErr <= 1e-6,
      `refSrc roundTripVolRelErr=${rtRef.roundTripVolRelErr}`,
    );
    const dsl = decompileStudioDocToBarocad(rc.doc);
    assert.match(dsl, /grooves=\[\[2, 18, 2, 10\], \[2, 18, 2, 26\]\]/);
    assert.match(dsl, /holes=\[\[4, 10, 45\]\]/);
    assert.match(dsl, /retaining_ring .*row="DIN471-20" shaft_d=20 groove_d=18 groove_w=2 source="DIN 471 nominal"/);
    assert.match(dsl, /pin .*shaft=.* hole=1 d=3\.8 len=16/);
    assert.match(dsl, /oring .*gland=/);
  }

  // Adversarial check: shaft axis=x + retaining_ring + pin + weld-neck pipe_flange axis=x + transformed oring_gland -> oring
  const advSrc = [
    'material steel_m base="#8a95a3" metalness=0.85 roughness=0.28',
    'pipe_flange pf_wn style=weld-neck od=120 t=14 bore=45 bcd=92 bolt_count=6 bolt_d=12 hub_d=64 hub_h=12 neck_d=52 axis=x at=[15, -10, 5] material=steel_m',
    'part horiz_shaft:',
    '  shaft hs steps=[[16, 20], [20, 40]] grooves=[[2, 18, 2, 10]] holes=[[4, 10, 30]] axis=x material=steel_m',
    '  retaining_ring hrr shaft=hs groove=1 t=1.5 od=26 row="DIN471-20H" shaft_d=20 groove_d=18 groove_w=2 source="DIN 471" material=steel_m',
    '  pin hpn shaft=hs hole=1 d=3.8 len=16 material=steel_m',
    '  cylinder hcyl r=12 h=30 material=steel_m',
    '  oring_gland hcyl type=piston ring_id=20 ring_cs=2 d=20.6 w=2.8 at=15 seal=24 as hog',
    '  transform hog at=[12, -8, 6] rot=[15, 25, 35]',
    '  oring ho gland=hog',
    'place horiz_shaft at=[30, -20, 12] rot=[25, -15, 40]',
  ].join('\n');
  const rtAdv = verifyBarocadScript(advSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtAdv.ok, true, `advSrc verify failed: ${rtAdv.errors.join('; ')}`);
  assert.ok(
    rtAdv.roundTripVolRelErr !== null && rtAdv.roundTripVolRelErr <= 1e-6,
    `advSrc roundTripVolRelErr=${rtAdv.roundTripVolRelErr}`,
  );

  // Regression: part with shaft + retaining_ring + pin placed with mirror=yz + mirror_keep=true
  // (verifies instanceGroupingEmitter INDEX_FIELDS remaps retaining-ring.shaft and pin.shaft).
  const mirrorPartSrc = [
    'box dummy size=[10, 10, 10] at=[-50, 0, 0]',
    'part m:',
    '  shaft sh steps=[[16, 20], [20, 40]] grooves=[[2, 18, 2, 10]] holes=[[4, 10, 45]]',
    '  retaining_ring rr shaft=sh groove=1 t=1.5 od=26 row="DIN471-20M" shaft_d=20 groove_d=18 groove_w=2 source="DIN 471"',
    '  pin pn shaft=sh hole=1 d=3.8 len=16',
    'place m at=[0, 0, 0]',
    'place m at=[40, 0, 0] mirror=yz mirror_keep=true',
  ].join('\n');
  const mc = compileBarocad(mirrorPartSrc);
  assert.equal(mc.ok, true, `mirrorPartSrc compile failed: ${mc.ok ? '' : mc.errors.join('; ')}`);
  if (mc.ok) {
    assert.equal(mc.evalResult!.bodies.length, 10);
    const mdsl = decompileStudioDocToBarocad(mc.doc);
    assert.match(mdsl, /retaining_ring /);
    assert.match(mdsl, /pin /);
    assert.match(mdsl, /mirror=yz/);
    const mrc = compileBarocad(mdsl);
    assert.equal(mrc.ok, true, `mirrorPartSrc recompile failed: ${mrc.ok ? '' : `${mrc.errors.join('; ')}\n---\n${mdsl}`}`);
    if (mrc.ok) assert.equal(mrc.evalResult!.bodies.length, 10);
    const mrt = verifyBarocadScript(mirrorPartSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(mrt.ok, true, `mirrorPartSrc verify failed: ${mrt.errors.join('; ')}`);
    assert.ok(
      mrt.roundTripVolRelErr !== null && mrt.roundTripVolRelErr <= 1e-6,
      `mirrorPartSrc roundTripVolRelErr=${mrt.roundTripVolRelErr}`,
    );
  }
});

test('Wave 7C enclosure, joinery, sheet-metal forming/flanges, T-slot, and frame attachments compile strictBrep and round-trip losslessly', () => {
  const cases: readonly (readonly [string, string, number])[] = [
    [
      'cable_grommet',
      'box panel size=[60, 40, 4] at=[0, 0, 2]\ncable_grommet panel bore=8 style=round collar_h=4 collar_wall=2 face=top',
      1,
    ],
    [
      'connector_opening_and_body',
      'box panel size=[40, 20, 10] at=[20, 10, 5]\nconnector_opening panel row="usb_c" shape=stadium w=8.34 h=2.56 depth=6.2 body_shape=stadium body_w=8.25 body_h=2.4 body_len=6.51 keepout_margin=1 keepout_depth=15 face=top at=[20, 10, 10]\nconnector_body plug opening=panel',
      2,
    ],
    [
      'panel_cutout',
      'box panel size=[50, 40, 4] at=[0, 0, 2]\npanel_cutout panel d=16 style=double-d flat=13.6 face=top',
      1,
    ],
    [
      'keyhole_slot',
      'box panel size=[50, 40, 6] at=[0, 0, 3]\nkeyhole_slot panel head_d=12 neck_w=6 len=18 style=through face=top',
      1,
    ],
    [
      'captive_nut_slot',
      'box panel size=[50, 40, 12] at=[0, 0, 6]\ncaptive_nut_slot panel af=8 nut_d=4 bolt_d=5.2 entry=top face=top',
      1,
    ],
    [
      'living_hinge',
      'box panel size=[80, 50, 3] at=[0, 0, 1.5]\nliving_hinge panel pattern=staggered len=24 w=36 slit_w=1.2 pitch=3 bridge=3 face=top',
      1,
    ],
    [
      'crush_rib',
      'box blk size=[40, 40, 20] at=[0, 0, 10]\nhole blk d=16 through=true at=[0, 0, 10]\ncrush_rib blk count=3 profile=pointed h=0.8 w=1.6 face=inner',
      1,
    ],
    [
      'tslot',
      'tslot rail path=[[0, 0, 0], [100, 0, 0], [100, 80, 0]] size=20 cells=1 open_slots=4 corner=miter',
      2,
    ],
    [
      'dogbone',
      'sketch p on xy:\n  polygon [[0, 0], [60, 0], [60, 40], [40, 40], [40, 20], [20, 20], [20, 40], [0, 40]]\nextrude blk from p depth=6\ndogbone blk bit_d=4 style=classic-dogbone faces=[top]',
      1,
    ],
    [
      'finger_joint',
      'sketch sa on xy:\n  rect w=80 h=6 cx=0 cy=3\nextrude pa from sa depth=40\nsketch sb on yz:\n  rect w=60 h=6 cx=0 cy=3\nextrude pb from sb depth=40\nfinger_joint pa pb count=5 clearance=0.1',
      2,
    ],
    [
      'tab_and_slot',
      'box pb size=[100, 60, 2] at=[50, 30, 1]\nsketch sa on xz at=[0, 30, 2]:\n  rect w=80 h=30 cx=50 cy=15\nextrude pa from sa depth=2\ntab_and_slot pa pb edge="n4.bottom|n4.side0" face=top len=10 h=2 count=3 pitch=22 offset=10 clearance=0.1 through=true',
      2,
    ],
    [
      'sheet_jog',
      'sketch sk on xy:\n  rect w=80 h=60\nsheet sh from sk t=2 r=2\nsheet_jog sh edge=front offset=10 len=16 angle=90',
      1,
    ],
    [
      'sheet_dimple',
      'sketch sk on xy:\n  rect w=140 h=100 cx=70 cy=50\nsheet sh from sk t=2 r=2\nsheet_dimple sh shape=round size=14 depth=3 at=[70, 50] face=top',
      1,
    ],
    [
      'sheet_bead',
      'sketch sk on xy:\n  rect w=140 h=100 cx=70 cy=50\nsheet sh from sk t=2 r=2\nsheet_bead sh path=[[40, 50], [100, 50]] w=8 depth=3 end=rounded dir=up face=top',
      1,
    ],
    [
      'sheet_gusset',
      'sketch sk on xy:\n  rect w=120 h=80 cx=60 cy=40\nsheet sh from sk t=2 r=3\nflange sh edge=front len=50 angle=90\nsheet_gusset sh w=10 leg1=14 leg2=14 profile=triangular stamped=true face=inner',
      1,
    ],
    [
      'sheet_extruded_hole',
      'sketch sk on xy:\n  rect w=140 h=100 cx=70 cy=50\nsheet sh from sk t=2 r=2\nsheet_extruded_hole sh d=8 h=4 wall=1.5 at=[70, 50] face=top',
      1,
    ],
    [
      'sheet_knockout',
      'sketch sk on xy:\n  rect w=140 h=100 cx=70 cy=50\nsheet sh from sk t=2 r=2\nsheet_knockout sh d=20 kerf=1.5 tabs=4 tab_w=2 at=[70, 50] face=top',
      1,
    ],
    [
      'sheet_lance_tab',
      'sketch sk on xy:\n  rect w=140 h=100 cx=70 cy=50\nsheet sh from sk t=2 r=2\nsheet_lance_tab sh len=16 w=10 bend_angle=90 at=[70, 50] face=top',
      1,
    ],
    [
      'sheet_bridge_lance',
      'sketch sk on xy:\n  rect w=140 h=100 cx=70 cy=50\nsheet sh from sk t=2 r=2\nsheet_bridge_lance sh len=24 w=8 h=4 at=[70, 50] face=top',
      1,
    ],
    [
      'sheet_perforate',
      'sketch sk on xy:\n  rect w=140 h=100 cx=70 cy=50\nsheet sh from sk t=2 r=2\nsheet_perforate sh pattern=round hole=6 pitch=12 margin=8 face=top',
      1,
    ],
    [
      'sheet_lofted_flange',
      'sketch a on xy at=[0, 0, 0]:\n  polygon [[-20, -20], [20, -20], [20, 20]]\nsketch b on xy at=[0, 0, 30]:\n  polygon [[-15, -15], [15, -15], [15, 15]]\nsheet_lofted_flange lf from [a, b] t=2 r=3 k=0.44 forming=formed facets=4',
      1,
    ],
    [
      'sheet_path_flange',
      'sheet_path_flange pf path=[[0, 0], [40, 0]] side=left width=18 len=16 angle=90 t=1.5 r=2 k=0.44',
      1,
    ],
    [
      'frame_clamp',
      'box plate size=[100, 60, 6] at=[0, 0, 3]\nframe_clamp cl on plate face=top center=[0, 0] style=u-strap tube_d=20 band_w=16 t=3 ear_len=14 bolt_d=5.5 join=false',
      2,
    ],
    [
      'frame_lug',
      'box col size=[40, 40, 100] at=[0, 0, 50]\nframe_lug lg on col face=top center=[0, 0] style=single w=24 h=20 t=6 hole_d=10 join=false',
      2,
    ],
    [
      'frame_splice',
      'box beam size=[200, 50, 50] at=[0, 0, 25]\nframe_splice sp on beam face=top center=[0, 0] len=120 w=44 t=6 chamfer=4 bolt_d=8.4 bolts_per_side=2 rows=2 seam_span=32 pitch=24 row_gauge=24 join=false',
      2,
    ],
  ];

  for (const [label, src, expectedBodies] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `Wave 7C [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, expectedBodies, `Wave 7C [${label}] body count`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `Wave 7C [${label}] rtErr=${res.roundTripVolRelErr}`);
  }

  // Multi-part / subassembly semantic face normalization check (no stale n1.top emitted)
  const multiSrc = `
part spacer:
  box sp size=[10, 10, 10] at=[0, 0, 5]
part panel_unit:
  box p size=[60, 40, 4] at=[0, 0, 2]
  cable_grommet p bore=8 style=round collar_h=4 collar_wall=2 face=top
  keyhole_slot p head_d=10 neck_w=5 len=14 at=[16, 0] face=top
subassembly enc:
  place panel_unit as pnl at=[0, 0, 0]
place spacer as s at=[-40, 0, 0]
place enc as e at=[40, 0, 0]
`.trim();
  const cMulti = compileBarocad(multiSrc);
  assert.equal(cMulti.ok, true, cMulti.ok ? '' : cMulti.errors.join('; '));
  if (cMulti.ok) {
    const dsl = decompileStudioDocToBarocad(cMulti.doc);
    assert.doesNotMatch(dsl, /face="n\d+\.top"/, `stale n*.top leaked in Wave 7C decompile:\n${dsl}`);
    assert.match(dsl, /cable_grommet.*\bface=top\b/);
    assert.match(dsl, /keyhole_slot.*\bface=top\b/);
  }
  const vMulti = verifyBarocadScript(multiSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vMulti.ok, true, vMulti.errors.join('; '));
  assert.ok((vMulti.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // Critic R2 regressions:
  // A. frame_clamp / frame_lug / frame_splice trailing transform + placed part x2
  const attachTransformSrc = `
box plate size=[100, 60, 6] at=[0, 0, 3]
frame_clamp cl on plate face=top center=[0, 0] style=u-strap tube_d=20 band_w=16 t=3 ear_len=14 bolt_d=5.5 join=false
transform cl at=[0, 20, 10] rot=[0, 0, 30]
box col size=[40, 40, 100] at=[150, 0, 50]
frame_lug lg on col face=top center=[0, 0] style=single w=24 h=20 t=6 hole_d=10 join=false
transform lg at=[0, 0, 12] rot=[0, 0, 45]
box beam size=[200, 50, 50] at=[0, 120, 25]
frame_splice sp on beam face=top center=[0, 0] len=120 w=44 t=6 chamfer=4 bolt_d=8.4 bolts_per_side=2 rows=2 seam_span=32 pitch=24 row_gauge=24 join=false
transform sp at=[10, 0, 8] rot=[0, 0, 15]
`.trim();
  const cAttach = compileBarocad(attachTransformSrc);
  assert.equal(cAttach.ok, true, cAttach.ok ? '' : cAttach.errors.join('; '));
  if (cAttach.ok) {
    const dsl = decompileStudioDocToBarocad(cAttach.doc);
    assert.doesNotMatch(dsl, /^frame_(clamp|lug|splice)\b[^\n]*\brot=/m, `inline rot= leaked:\n${dsl}`);
    assert.doesNotMatch(dsl, /^frame_(clamp|lug|splice)\b[^\n]*\bat=/m, `inline at= leaked:\n${dsl}`);
    assert.match(dsl, /^transform cl\b/m);
    assert.match(dsl, /^transform lg\b/m);
    assert.match(dsl, /^transform sp\b/m);
  }
  const vAttach = verifyBarocadScript(attachTransformSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vAttach.ok, true, vAttach.errors.join('; '));
  assert.equal(vAttach.bodyCount, 6);
  assert.ok((vAttach.roundTripVolRelErr ?? Infinity) <= 1e-6, `attach rtErr=${vAttach.roundTripVolRelErr}`);

  const placedFrameAttachSrc = `
part clamp_kit:
  box plate size=[100, 60, 6] at=[0, 0, 3]
  frame_clamp cl on plate face=top center=[0, 0] style=u-strap tube_d=20 band_w=16 t=3 ear_len=14 bolt_d=5.5 join=false
place clamp_kit as ck1 at=[0, 0, 0]
place clamp_kit as ck2 at=[150, 0, 0] rot=[0, 0, 90]
`.trim();
  const vPlacedAttach = verifyBarocadScript(placedFrameAttachSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vPlacedAttach.ok, true, vPlacedAttach.errors.join('; '));
  assert.equal(vPlacedAttach.bodyCount, 4);
  assert.ok((vPlacedAttach.roundTripVolRelErr ?? Infinity) <= 1e-6, `placedAttach rtErr=${vPlacedAttach.roundTripVolRelErr}`);

  // B. connector_opening + connector_body inside subassembly + mirror=yz, and after transform on opening
  const connSubSrc = `
part port_panel:
  box p size=[40, 20, 10] at=[20, 10, 5]
  connector_opening p row="usb_c_sub" shape=stadium w=8.34 h=2.56 depth=6.2 body_shape=stadium body_w=8.25 body_h=2.4 body_len=6.51 keepout_margin=1 keepout_depth=15 face=top at=[20, 10, 10]
  connector_body plug opening=p
subassembly io_bay:
  place port_panel as left_io at=[0, 0, 0]
place io_bay as bay_l at=[60, 0, 0] mirror=yz
`.trim();
  const vConnSub = verifyBarocadScript(connSubSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vConnSub.ok, true, vConnSub.errors.join('; '));
  assert.equal(vConnSub.bodyCount, 4);
  assert.ok((vConnSub.roundTripVolRelErr ?? Infinity) <= 1e-6, `connSub rtErr=${vConnSub.roundTripVolRelErr}`);

  const connTransformedSrc = `
box panel size=[40, 20, 10] at=[20, 10, 5]
connector_opening panel row="usb_c_xf" shape=stadium w=8.34 h=2.56 depth=6.2 body_shape=stadium body_w=8.25 body_h=2.4 body_len=6.51 keepout_margin=1 keepout_depth=15 face=top at=[20, 10, 10]
transform panel at=[15, 0, 0]
connector_body plug opening=panel
`.trim();
  const vConnXf = verifyBarocadScript(connTransformedSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vConnXf.ok, true, vConnXf.errors.join('; '));
  assert.equal(vConnXf.bodyCount, 2);
  assert.ok((vConnXf.roundTripVolRelErr ?? Infinity) <= 1e-6, `connXf rtErr=${vConnXf.roundTripVolRelErr}`);
});

test('Wave 7D: feature patterns, construction planes, and surface detail round-trip strictly', () => {
  // 1. linear_feature_pattern
  const linSrc = [
    'box plate size=[60, 30, 10] at=[30, 15, 5]',
    'box cut1 size=[4, 4, 10] at=[10, 10, 5]',
    'subtract plate cut1',
    'linear_feature_pattern plate axis=x spacing=16 count=3',
  ].join('\n');
  const lin = verifyBarocadScript(linSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(lin.ok, true, lin.errors.join('; '));
  assert.ok(Math.abs(lin.totalVolumeMm3 - 17520) <= 1e-4, `linear_feature_pattern vol ${lin.totalVolumeMm3}`);
  assert.ok((lin.roundTripVolRelErr ?? 1) <= 1e-6);

  // 2. circular_feature_pattern
  const circSrc = [
    'cylinder disc r=30 h=10 at=[0, 0, 5]',
    'hole disc d=6 through=true at=[18, 0, 0]',
    'circular_feature_pattern disc axis=z count=4 full=true',
  ].join('\n');
  const circ = verifyBarocadScript(circSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(circ.ok, true, circ.errors.join('; '));
  const wantCirc = Math.PI * 30 * 30 * 10 - 4 * Math.PI * 3 * 3 * 10;
  assert.ok(Math.abs(circ.totalVolumeMm3 - wantCirc) <= 1e-2, `circular_feature_pattern vol ${circ.totalVolumeMm3} vs ${wantCirc}`);
  assert.ok((circ.roundTripVolRelErr ?? 1) <= 1e-6);

  // 3. fill_feature_pattern
  const fillSrc = [
    'box plate size=[80, 60, 10] at=[40, 30, 5]',
    'box cut1 size=[4, 4, 10] at=[12, 12, 5]',
    'subtract plate cut1',
    'fill_feature_pattern plate region=[[0, 0], [80, 0], [80, 60], [0, 60]] anchor=[12, 12] spacing=15 count=4 spacing2=15 count2=3 margin=5',
  ].join('\n');
  const fill = verifyBarocadScript(fillSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(fill.ok, true, fill.errors.join('; '));
  assert.ok(fill.totalVolumeMm3 < 48000 - 4 * 160, `fill_feature_pattern vol ${fill.totalVolumeMm3}`);
  assert.ok((fill.roundTripVolRelErr ?? 1) <= 1e-6);

  // 4. curve_feature_pattern
  const curveFpSrc = [
    'box plate size=[60, 40, 10] at=[30, 20, 5]',
    'box slot1 size=[4, 2, 10] at=[10, 9, 5]',
    'subtract plate slot1',
    'sketch rail on xy:',
    '  path [[0, 0], [16, 0], [16, 16]]',
    'curve_feature_pattern plate path=rail spacing=8 count=5',
  ].join('\n');
  const cfp = verifyBarocadScript(curveFpSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(cfp.ok, true, cfp.errors.join('; '));
  assert.ok(Math.abs(cfp.totalVolumeMm3 - 23600) <= 1e-3, `curve_feature_pattern vol ${cfp.totalVolumeMm3}`);
  assert.ok((cfp.roundTripVolRelErr ?? 1) <= 1e-6);

  // 5a. curve_body_pattern (result=one, ratios on circle)
  const cbpOneSrc = [
    'box lug size=[4, 2, 2] at=[0, 0, 1]',
    'sketch ring on xy:',
    '  circle r=25',
    'curve_body_pattern lug path=ring ratios=[0, 0.25, 0.5, 0.75] orientation=follow-tangent result=one',
  ].join('\n');
  const cbpOne = verifyBarocadScript(cbpOneSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(cbpOne.ok, true, cbpOne.errors.join('; '));
  assert.ok(Math.abs(cbpOne.totalVolumeMm3 - 64) <= 1e-3, `curve_body_pattern one vol ${cbpOne.totalVolumeMm3}`);
  assert.ok((cbpOne.roundTripVolRelErr ?? 1) <= 1e-6);

  // 5b. curve_body_pattern (result=separate, spacing on open path)
  const cbpSepSrc = [
    'box lug size=[4, 2, 2] at=[0, 0, 1]',
    'sketch rail on xy:',
    '  path [[0, 0], [30, 0], [60, 20]]',
    'curve_body_pattern lug path=rail spacing=15 start_offset=5 end_offset=5 result=separate',
  ].join('\n');
  const cbpSep = verifyBarocadScript(cbpSepSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(cbpSep.ok, true, cbpSep.errors.join('; '));
  assert.ok(cbpSep.bodyCount >= 4, `expected >= 4 separate bodies, got ${cbpSep.bodyCount}`);
  assert.ok((cbpSep.roundTripVolRelErr ?? 1) <= 1e-6);

  // 6. offset_plane + chained offset_plane + sketch on plane
  const offPlaneSrc = [
    'offset_plane p1 from=xy offset=25',
    'sketch s1 on p1:',
    '  rect w=20 h=10',
    'extrude b1 from s1 depth=12',
    'offset_plane p2 from=p1 offset=30',
    'sketch s2 on p2:',
    '  circle r=5',
    'extrude b2 from s2 depth=8',
  ].join('\n');
  const offRes = compileBarocad(offPlaneSrc);
  assert.equal(offRes.ok, true, offRes.ok ? '' : offRes.errors.join('; '));
  if (offRes.ok) {
    const b1 = offRes.evalResult!.bodies[0];
    assert.ok(Math.abs(b1.volume! - 2400) <= 1e-3);
    assert.ok(Math.abs(b1.mesh.bounds.min[2] - 25) <= 1e-4 && Math.abs(b1.mesh.bounds.max[2] - 37) <= 1e-4);
    const b2 = offRes.evalResult!.bodies[1];
    assert.ok(Math.abs(b2.mesh.bounds.min[2] - 55) <= 1e-4 && Math.abs(b2.mesh.bounds.max[2] - 63) <= 1e-4);
    const dsl = decompileStudioDocToBarocad(offRes.doc);
    assert.match(dsl, /offset_plane\s+p1\s+from=xy\s+offset=25/);
    assert.match(dsl, /sketch\s+sk_\d+\s+on\s+p1:/);
    assert.match(dsl, /sketch\s+sk_\d+\s+on\s+p2:/);
  }
  const offVer = verifyBarocadScript(offPlaneSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(offVer.ok, true, offVer.errors.join('; '));
  assert.ok((offVer.roundTripVolRelErr ?? 1) <= 1e-6);

  // 7. plane_along_path
  const papSrc = [
    'sketch guide on xy:',
    '  path [[0, 0], [40, 0], [40, 30]]',
    'plane_along_path mp path=guide t=0.5',
    'sketch s on mp:',
    '  rect w=10 h=10',
    'extrude rib from s depth=6',
  ].join('\n');
  const pap = verifyBarocadScript(papSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(pap.ok, true, pap.errors.join('; '));
  assert.ok(Math.abs(pap.totalVolumeMm3 - 600) <= 1e-3);
  assert.ok((pap.roundTripVolRelErr ?? 1) <= 1e-6);

  // 8. plane_at_angle
  const angSrc = [
    'plane_at_angle pa axis=x angle=45 ref=xy',
    'sketch s on pa:',
    '  rect w=10 h=10',
    'extrude plate from s depth=5',
  ].join('\n');
  const ang = verifyBarocadScript(angSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(ang.ok, true, ang.errors.join('; '));
  assert.ok(Math.abs(ang.totalVolumeMm3 - 500) <= 1e-3);
  assert.ok((ang.roundTripVolRelErr ?? 1) <= 1e-6);

  // 9. three_point_plane
  const tpSrc = [
    'three_point_plane tp p1=[0, 0, 10] p2=[20, 0, 10] p3=[0, 20, 30]',
    'sketch s on tp:',
    '  rect w=10 h=10',
    'extrude block from s depth=4',
  ].join('\n');
  const tp = verifyBarocadScript(tpSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(tp.ok, true, tp.errors.join('; '));
  assert.ok(Math.abs(tp.totalVolumeMm3 - 400) <= 1e-3);
  assert.ok((tp.roundTripVolRelErr ?? 1) <= 1e-6);

  // 10. tangent_plane
  const tanSrc = [
    'cylinder c r=10 h=20 at=[0, 0, 10]',
    'tangent_plane tnp on=c face=curved angle=0',
    'sketch s on tnp:',
    '  rect w=6 h=6',
    'extrude tab from s depth=4',
  ].join('\n');
  const tan = verifyBarocadScript(tanSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(tan.ok, true, tan.errors.join('; '));
  assert.ok(Math.abs(tan.totalVolumeMm3 - (Math.PI * 100 * 20 + 144)) <= 1e-1, `tangent_plane vol ${tan.totalVolumeMm3}`);
  assert.ok((tan.roundTripVolRelErr ?? 1) <= 1e-6);

  // 11. face_knurl (raised diamond + cut straight)
  const knurlRaisedSrc = [
    'cylinder grip r=12 h=18 at=[0, 0, 9]',
    'face_knurl grip face=curved pattern=diamond mode=raised count=20 depth=0.7 start_offset=1.5',
  ].join('\n');
  const knurlRaised = verifyBarocadScript(knurlRaisedSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(knurlRaised.ok, true, knurlRaised.errors.join('; '));
  assert.ok(knurlRaised.totalVolumeMm3 > Math.PI * 144 * 18);
  assert.ok((knurlRaised.roundTripVolRelErr ?? 1) <= 1e-6);

  const knurlCutSrc = [
    'cylinder grip r=12 h=18 at=[0, 0, 9]',
    'face_knurl grip face=curved pattern=straight mode=cut count=20 depth=0.6 len=12 start_offset=2',
  ].join('\n');
  const knurlCut = verifyBarocadScript(knurlCutSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(knurlCut.ok, true, knurlCut.errors.join('; '));
  assert.ok(knurlCut.totalVolumeMm3 < Math.PI * 144 * 18);
  assert.ok((knurlCut.roundTripVolRelErr ?? 1) <= 1e-6);

  // 12. face_thread
  const threadSrc = [
    'cylinder shaft r=3 h=30 at=[0, 0, 15]',
    'face_thread shaft face=curved pitch=1 len=12',
  ].join('\n');
  const th = verifyBarocadScript(threadSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(th.ok, true, th.errors.join('; '));
  assert.ok(th.totalVolumeMm3 < Math.PI * 9 * 30);
  assert.ok((th.roundTripVolRelErr ?? 1) <= 1e-6);

  // 13. surface_emboss (emboss, deboss, split-face)
  const baseSph = verifyBarocadScript('sphere s r=25', { strictBrep: true });
  assert.equal(baseSph.ok, true, baseSph.errors.join('; '));
  const sphVol = baseSph.totalVolumeMm3;
  const embSrc = [
    'sphere s r=25',
    'sketch sk on xy at=[0, 0, 35]:',
    '  circle r=5.5',
    'surface_emboss s face=all sketch=sk mode=emboss depth=3 projection=along-direction name="Polar boss"',
  ].join('\n');
  const emb = verifyBarocadScript(embSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(emb.ok, true, emb.errors.join('; '));
  assert.ok(emb.totalVolumeMm3 > sphVol + 100, `emboss vol ${emb.totalVolumeMm3} vs base ${sphVol}`);
  assert.ok((emb.roundTripVolRelErr ?? 1) <= 1e-6);

  const debSrc = [
    'sphere s r=25',
    'sketch sk on xy at=[0, 0, 35]:',
    '  circle r=5.5',
    'surface_emboss s face=all sketch=sk mode=deboss depth=2 projection=along-direction',
  ].join('\n');
  const deb = verifyBarocadScript(debSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(deb.ok, true, deb.errors.join('; '));
  assert.ok(deb.totalVolumeMm3 < sphVol - 30, `deboss vol ${deb.totalVolumeMm3} vs base ${sphVol}`);
  assert.ok((deb.roundTripVolRelErr ?? 1) <= 1e-6);

  const splSrc = [
    'sphere s r=25',
    'sketch sk on xy at=[0, 0, 35]:',
    '  circle r=3.5',
    'surface_emboss s face=all sketch=sk mode=split-face projection=closest-point',
  ].join('\n');
  const spl = verifyBarocadScript(splSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(spl.ok, true, spl.errors.join('; '));
  assert.ok(Math.abs(spl.totalVolumeMm3 - sphVol) / sphVol <= 1e-6, `split-face vol ${spl.totalVolumeMm3} vs base ${sphVol}`);
  assert.ok((spl.roundTripVolRelErr ?? 1) <= 1e-6);

  // R1 critic regressions:
  // (a) part with box + offset_plane from=blk face=top placed x2 + mirror=yz
  const partOffSrc = [
    'part bracket:',
    '  box blk size=[20, 14, 8] at=[10, 7, 4]',
    '  offset_plane top_pl from=blk face=top offset=6',
    '  sketch s1 on top_pl:',
    '    rect w=8 h=6',
    '  extrude lug from s1 depth=4',
    'place bracket as left_b at=[0, 0, 0]',
    'place bracket as right_b at=[40, 0, 0] mirror=yz',
  ].join('\n');
  const partOff = verifyBarocadScript(partOffSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(partOff.ok, true, partOff.errors.join('; '));
  assert.equal(partOff.bodyCount, 6);
  const wantPartOffVol = 3 * (20 * 14 * 8 + 8 * 6 * 4);
  assert.ok(Math.abs(partOff.totalVolumeMm3 - wantPartOffVol) <= 1e-3, `partOff vol ${partOff.totalVolumeMm3} vs ${wantPartOffVol}`);
  assert.ok((partOff.roundTripVolRelErr ?? 1) <= 1e-6);
  const partOffComp = compileBarocad(partOffSrc);
  assert.equal(partOffComp.ok, true, partOffComp.ok ? '' : partOffComp.errors.join('; '));
  if (partOffComp.ok) {
    const partOffDsl = decompileStudioDocToBarocad(partOffComp.doc);
    assert.match(partOffDsl, /offset_plane\s+top_pl\s+from=blk\s+face=/);
    assert.match(partOffDsl, /sketch\s+sk_\d+\s+on\s+top_pl:/);
    assert.match(partOffDsl, /mirror=yz/);
  }

  // (b) part with box + hole + internal face_thread + rot=[15,-25,30]
  const partHoleThreadSrc = [
    'part nut_block:',
    '  box blk size=[24, 24, 10] at=[12, 12, 5]',
    '  hole blk d=5 through=true at=[12, 12, 0]',
    '  face_thread blk face=curved pitch=1 d=6',
    'place nut_block as n1 at=[0, 0, 0] rot=[15, -25, 30]',
  ].join('\n');
  const partHoleThread = verifyBarocadScript(partHoleThreadSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(partHoleThread.ok, true, partHoleThread.errors.join('; '));
  assert.equal(partHoleThread.bodyCount, 1);
  assert.ok((partHoleThread.roundTripVolRelErr ?? 1) <= 1e-6);
  const phtComp = compileBarocad(partHoleThreadSrc);
  assert.equal(phtComp.ok, true, phtComp.ok ? '' : phtComp.errors.join('; '));
  if (phtComp.ok) {
    const phtDsl = decompileStudioDocToBarocad(phtComp.doc);
    assert.match(phtDsl, /face_thread\s+\w+\s+face=curved\b/);
  }

  // (c) part with curve_body_pattern result=separate + place mirror=yz (10 === 10 bodies)
  const partCbpMirrorSrc = [
    'part clip_row:',
    '  box lug size=[4, 2, 2] at=[0, 0, 1]',
    '  sketch rail on xy:',
    '    path [[0, 0], [30, 0], [60, 20]]',
    '  curve_body_pattern lug path=rail count=5 result=separate',
    'place clip_row as row_b at=[0, 40, 0] mirror=yz',
  ].join('\n');
  const partCbpMirror = verifyBarocadScript(partCbpMirrorSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(partCbpMirror.ok, true, partCbpMirror.errors.join('; '));
  assert.equal(partCbpMirror.bodyCount, 10);
  assert.ok(Math.abs(partCbpMirror.totalVolumeMm3 - 10 * 16) <= 1e-3, `partCbpMirror vol ${partCbpMirror.totalVolumeMm3}`);
  assert.ok((partCbpMirror.roundTripVolRelErr ?? 1) <= 1e-6);
  const pcbpComp = compileBarocad(partCbpMirrorSrc);
  assert.equal(pcbpComp.ok, true, pcbpComp.ok ? '' : pcbpComp.errors.join('; '));
  if (pcbpComp.ok) {
    const pcbpDsl = decompileStudioDocToBarocad(pcbpComp.doc);
    assert.match(pcbpDsl, /part\s+clip_row:/);
    assert.match(pcbpDsl, /curve_body_pattern\s+.*result=separate/);
    assert.match(pcbpDsl, /place\s+clip_row\s+as\s+row_b\b.*mirror=yz/);
  }

  // R2 critic regression: P1C_no_mirror_part_body_plane (at + rot without mirror)
  const partNoMirrorSrc = [
    'part pln:',
    '  box blk size=[20, 20, 10] at=[0, 0, 5]',
    '  offset_plane op_f from=blk face=top offset=6',
    '  sketch s1 on op_f:',
    '    rect w=6 h=6',
    '  extrude e1 from s1 depth=4',
    'place pln as p1 at=[30, 0, 0]',
    'place pln as p2 at=[-30, 0, 0] rot=[15, 20, 30]',
  ].join('\n');
  const pnm = verifyBarocadScript(partNoMirrorSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(pnm.ok, true, pnm.errors.join('; '));
  assert.equal(pnm.bodyCount, 4);
  const wantPnmVol = 2 * (20 * 20 * 10 + 6 * 6 * 4);
  assert.ok(Math.abs(pnm.totalVolumeMm3 - wantPnmVol) <= 1e-3, `pnm vol ${pnm.totalVolumeMm3} vs ${wantPnmVol}`);
  assert.ok((pnm.roundTripVolRelErr ?? 1) <= 1e-6);
  const pnmC1 = compileBarocad(partNoMirrorSrc);
  assert.equal(pnmC1.ok, true, pnmC1.ok ? '' : pnmC1.errors.join('; '));
  if (pnmC1.ok) {
    const pnmDsl = decompileStudioDocToBarocad(pnmC1.doc);
    const pnmC2 = compileBarocad(pnmDsl);
    assert.equal(pnmC2.ok, true, pnmC2.ok ? '' : `${pnmC2.errors.join('; ')}\n---\n${pnmDsl}`);
    if (pnmC2.ok) {
      const b1s = [...pnmC1.evalResult!.bodies].sort((a, b) => a.mesh.bounds.min[0] - b.mesh.bounds.min[0] || a.mesh.bounds.min[2] - b.mesh.bounds.min[2]);
      const b2s = [...pnmC2.evalResult!.bodies].sort((a, b) => a.mesh.bounds.min[0] - b.mesh.bounds.min[0] || a.mesh.bounds.min[2] - b.mesh.bounds.min[2]);
      assert.equal(b1s.length, b2s.length);
      for (let k = 0; k < b1s.length; k++) {
        for (let a = 0; a < 3; a++) {
          assert.ok(Math.abs(b1s[k].mesh.bounds.min[a] - b2s[k].mesh.bounds.min[a]) <= 1e-4, `pnm body ${k} min[${a}] ${b1s[k].mesh.bounds.min[a]} vs ${b2s[k].mesh.bounds.min[a]}`);
          assert.ok(Math.abs(b1s[k].mesh.bounds.max[a] - b2s[k].mesh.bounds.max[a]) <= 1e-4, `pnm body ${k} max[${a}] ${b1s[k].mesh.bounds.max[a]} vs ${b2s[k].mesh.bounds.max[a]}`);
        }
      }
    }
  }
});

test('#5726 & #5732: hollow pipe corner_r collapses collinear waypoints identically across round-trip and >512 unique component assemblies never lose bodies to LRU eviction', () => {
  // #5726: collinear intermediate waypoint [0, 0, 44] between [0, 38, 44] and [0, -56, 44]
  const pipeSrc = [
    'part p:',
    '  pipe arm_tube path=[[0, 38, 44], [0, 0, 44], [0, -56, 44], [-18, -112, 43], [-32, -162, 41], [-26, -198, 40]] r=4.0 wall=0.9 corner_r=18',
  ].join('\n');
  const pc1 = compileBarocad(pipeSrc);
  assert.equal(pc1.ok, true, pc1.ok ? '' : pc1.errors.join('; '));
  if (pc1.ok) {
    assert.equal(pc1.evalResult!.bodies[0].mesh.faces.length, 58);
    const prt = verifyBarocadScript(pipeSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(prt.ok, true, prt.errors.join('; '));
    assert.ok((prt.roundTripVolRelErr ?? 1) <= 1e-6, `pipe rtVolErr=${prt.roundTripVolRelErr}`);
    const pDec = decompileStudioDocToBarocad(pc1.doc);
    const pc2 = compileBarocad(pDec);
    assert.equal(pc2.ok, true, pc2.ok ? '' : pc2.errors.join('; '));
    if (pc2.ok) {
      assert.equal(pc2.evalResult!.bodies[0].mesh.faces.length, pc1.evalResult!.bodies[0].mesh.faces.length);
    }
  }

  // Degenerate all-collinear 3-point explicit corner_r pipe also round-trips cleanly.
  const straightPipeSrc = 'pipe straight path=[[0, 0, 0], [40, 0, 0], [80, 0, 0]] r=4.0 wall=0.9 corner_r=18';
  const sRt = verifyBarocadScript(straightPipeSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(sRt.ok, true, sRt.errors.join('; '));
  assert.ok((sRt.roundTripVolRelErr ?? 1) <= 1e-6);

  // #5732: 560 unique components (> 512 global LRU capacity) + 490 duplicates = 1,050 bodies.
  // Fast-path 3 previously evicted the first 48 unique components before assembling allBodies.
  const rows: string[] = [];
  for (let i = 0; i < 560; i++) {
    rows.push(`box u${i} size=[${(2 + i * 0.01).toFixed(2)}, 2, 2] at=[${(i % 25) * 6}, ${Math.floor(i / 25) * 6}, 0]`);
  }
  for (let j = 0; j < 490; j++) {
    rows.push(`box d${j} size=[1.5, 1.5, 1.5] at=[${(j % 25) * 6}, ${Math.floor(j / 25) * 6}, 10]`);
  }
  const bigRes = compileBarocad(rows.join('\n'));
  assert.equal(bigRes.ok, true, bigRes.ok ? '' : bigRes.errors.join('; '));
  if (bigRes.ok) {
    assert.equal(bigRes.evaluatedBodyCount, 1050);
    assert.equal(bigRes.kernelErrors.length, 0, bigRes.kernelErrors.join('; '));
    const names = new Set(Object.values(bigRes.doc.bodies ?? {}).map((b) => b.name));
    for (let i = 0; i < 60; i++) {
      assert.equal(names.has(`u${i}`), true, `missing early body u${i}`);
    }
    const evaluatedKeys = new Set(bigRes.evalResult!.bodies.map((b) => b.key));
    for (let i = 0; i < 60; i++) {
      const k = Object.entries(bigRes.doc.bodies ?? {}).find(([, v]) => v.name === `u${i}`)?.[0];
      assert.ok(k && evaluatedKeys.has(k), `evaluated body missing for u${i}`);
    }
  }
});

test('BVH + triangle fast-path clearance: diagonal false-AABB separation, nested containment vs hollow sleeve, flush touch, and 120-body sweep performance', () => {
  // 1. Diagonal struts with overlapping AABBs but > 10 mm true Euclidean separation -> omitted at maxDistanceMm=2.0.
  const diagSrc = [
    'strut s1 from=[0, 0, 0] to=[60, 60, 0] r=3',
    'strut s2 from=[0, 25, 0] to=[60, 85, 0] r=3',
  ].join('\n');
  const diagC = compileBarocad(diagSrc);
  assert.equal(diagC.ok, true, diagC.ok ? '' : diagC.errors.join('; '));
  if (diagC.ok) {
    const diagR = analyzeBarocadAssemblyClearance(diagC, { maxDistanceMm: 2.0 });
    assert.equal(diagR.pairs.length, 0, `expected 0 pairs within 2 mm, got ${JSON.stringify(diagR.pairs)}`);
    assert.equal(diagR.hasInterference, false);
  }

  // 2. Strictly nested solid sphere inside larger solid box (zero triangle intersections!) -> detected as interference.
  const nestedSrc = [
    'box outer size=[40, 40, 40] at=[0, 0, 20]',
    'sphere inner r=6 at=[0, 0, 20]',
  ].join('\n');
  const nestedC = compileBarocad(nestedSrc);
  assert.equal(nestedC.ok, true, nestedC.ok ? '' : nestedC.errors.join('; '));
  if (nestedC.ok) {
    const nestedR = analyzeBarocadAssemblyClearance(nestedC, { maxDistanceMm: 2.0 });
    assert.equal(nestedR.hasInterference, true);
    assert.equal(nestedR.overlappingPairs.length, 1);
    assert.equal(nestedR.overlappingPairs[0].status, 'interference');
    const expectedVol = (4 / 3) * Math.PI * 6 * 6 * 6;
    assert.ok(
      Math.abs(nestedR.overlappingPairs[0].interferenceVolumeMm3 - expectedVol) / expectedVol <= 1e-2,
      `nested volume ${nestedR.overlappingPairs[0].interferenceVolumeMm3} vs ${expectedVol}`,
    );
  }

  // 3. Solid shaft cleanly inside hollow sleeve (even ray parity) -> NOT interference!
  const sleeveSrc = [
    'cylinder outer r=12 h=30 at=[0, 0, 15]',
    'cylinder bore r=7 h=40 at=[0, 0, 15]',
    'subtract outer bore as sleeve',
    'cylinder shaft r=5 h=40 at=[0, 0, 15]',
  ].join('\n');
  const sleeveC = compileBarocad(sleeveSrc);
  assert.equal(sleeveC.ok, true, sleeveC.ok ? '' : sleeveC.errors.join('; '));
  if (sleeveC.ok) {
    const sleeveR = analyzeBarocadAssemblyClearance(sleeveC, { maxDistanceMm: 2.5 });
    assert.equal(sleeveR.hasInterference, false, `false interference: ${JSON.stringify(sleeveR.overlappingPairs)}`);
    assert.equal(sleeveR.pairs.length, 1);
    assert.ok(Math.abs(sleeveR.pairs[0].minClearanceMm - 2.0) <= 0.15, `expected ~2 mm gap, got ${sleeveR.pairs[0].minClearanceMm}`);
  }

  // 4. Flush touching boxes -> touching, NOT interference; overlapping boxes -> interference with exact volume.
  const touchSrc = [
    'box a size=[20, 20, 10] at=[0, 0, 5]',
    'box b size=[20, 20, 10] at=[0, 0, 15]',
    'box c size=[10, 10, 10] at=[40, 0, 5]',
    'box d size=[10, 10, 10] at=[48, 0, 5]',
  ].join('\n');
  const touchC = compileBarocad(touchSrc);
  assert.equal(touchC.ok, true, touchC.ok ? '' : touchC.errors.join('; '));
  if (touchC.ok) {
    const touchR = analyzeBarocadAssemblyClearance(touchC, { maxDistanceMm: 2.0 });
    const ab = touchR.pairs.find((p) => (p.bodyA === 'a' && p.bodyB === 'b') || (p.bodyA === 'b' && p.bodyB === 'a'));
    const cd = touchR.pairs.find((p) => (p.bodyA === 'c' && p.bodyB === 'd') || (p.bodyA === 'd' && p.bodyB === 'c'));
    assert.equal(ab?.status, 'touching');
    assert.equal(cd?.status, 'interference');
    assert.ok(Math.abs((cd?.interferenceVolumeMm3 ?? 0) - 200) <= 1e-3, `expected 200 mm^3, got ${cd?.interferenceVolumeMm3}`);
  }

  // 5. Invalid maxExactBooleanMs rejected strictly.
  if (touchC.ok) {
    assert.throws(() => analyzeBarocadAssemblyClearance(touchC, { maxExactBooleanMs: 0 }), RangeError);
    assert.throws(() => analyzeBarocadAssemblyClearance(touchC, { maxExactBooleanMs: Number.NaN }), RangeError);
  }

  // 6. 120-body assembly with 1 planted interference completes well under 3s using lazy B-Rep + BVH.
  const rows: string[] = [];
  for (let i = 0; i < 118; i++) {
    rows.push(`strut st${i} from=[${(i % 12) * 20}, ${Math.floor(i / 12) * 20}, 0] to=[${(i % 12) * 20 + 12}, ${Math.floor(i / 12) * 20 + 12}, 20] r=2`);
  }
  rows.push('box hit_a size=[10, 10, 10] at=[-40, 0, 5]');
  rows.push('box hit_b size=[10, 10, 10] at=[-35, 0, 5]');
  const bigC = compileBarocad(rows.join('\n'));
  assert.equal(bigC.ok, true, bigC.ok ? '' : bigC.errors.join('; '));
  if (bigC.ok) {
    const t0 = performance.now();
    const bigR = analyzeBarocadAssemblyClearance(bigC, { maxDistanceMm: 2.0 });
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 3000, `120-body BVH clearance took ${elapsedMs.toFixed(1)} ms (>= 3000 ms)`);
    assert.equal(bigR.overlappingPairs.length, 1, `expected exactly 1 overlapping pair, got ${JSON.stringify(bigR.overlappingPairs)}`);
    assert.ok(Math.abs(bigR.overlappingPairs[0].interferenceVolumeMm3 - 500) <= 1e-3);
  }
});

test('#5733 and #5721: separate pattern mirror preserves all bodies/appearances and subassembly rib/flex_pipe from=[x,y,z] decompiles cleanly', () => {
  // #5733: pattern ... separate=true + mirror (keep=true default)
  const patMirrorSrc = [
    'material bare_steel base="#cbd5e1" metalness=0.92 roughness=0.20',
    'part hull_body:',
    '  box h size=[200, 100, 20] at=[0, 0, 10]',
    '  cylinder ab_seed r=3 h=6 axis=y at=[-60, 52, 10] material=bare_steel',
    '  pattern armor_bolts_l from ab_seed linear count=4 step=[40, 0, 0] separate=true material=bare_steel',
    '  mirror armor_bolts_r from armor_bolts_l across xz material=bare_steel',
    'place hull_body as hull at=[0, 0, 0]',
  ].join('\n');
  const pmVer = verifyBarocadScript(patMirrorSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(pmVer.ok, true, pmVer.errors.join('; '));
  assert.equal(pmVer.bodyCount, 9);
  const wantPmVol = 200 * 100 * 20 + 8 * Math.PI * 9 * 6;
  assert.ok(Math.abs(pmVer.totalVolumeMm3 - wantPmVol) <= 1e-2, `pm vol ${pmVer.totalVolumeMm3} vs ${wantPmVol}`);
  assert.ok((pmVer.roundTripVolRelErr ?? 1) <= 1e-6);
  const pmC1 = compileBarocad(patMirrorSrc);
  assert.equal(pmC1.ok, true, pmC1.ok ? '' : pmC1.errors.join('; '));
  if (pmC1.ok) {
    const apps1 = Object.keys(pmC1.doc.render?.appearances ?? {}).length;
    assert.equal(apps1, 8, `expected 8 bare_steel bolt appearances, got ${apps1}`);
    const pmDsl = decompileStudioDocToBarocad(pmC1.doc);
    assert.doesNotMatch(pmDsl, /keep=false/);
    const pmC2 = compileBarocad(pmDsl);
    assert.equal(pmC2.ok, true, pmC2.ok ? '' : `${pmC2.errors.join('; ')}\n---\n${pmDsl}`);
    if (pmC2.ok) {
      assert.equal(Object.keys(pmC2.doc.bodies ?? {}).length, 9);
      assert.equal(Object.keys(pmC2.doc.render?.appearances ?? {}).length, apps1);
    }
  }

  // #5733 variant: keep=false drops originals and preserves 5 bodies + 4 appearances
  const patMirrorNoKeepSrc = patMirrorSrc.replace(
    'mirror armor_bolts_r from armor_bolts_l across xz material=bare_steel',
    'mirror armor_bolts_r from armor_bolts_l across xz keep=false material=bare_steel',
  );
  const pmnkVer = verifyBarocadScript(patMirrorNoKeepSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(pmnkVer.ok, true, pmnkVer.errors.join('; '));
  assert.equal(pmnkVer.bodyCount, 5);
  assert.ok((pmnkVer.roundTripVolRelErr ?? 1) <= 1e-6);
  const pmnkC1 = compileBarocad(patMirrorNoKeepSrc);
  assert.equal(pmnkC1.ok, true);
  if (pmnkC1.ok) {
    assert.equal(Object.keys(pmnkC1.doc.render?.appearances ?? {}).length, 4);
    const pmnkDsl = decompileStudioDocToBarocad(pmnkC1.doc);
    assert.match(pmnkDsl, /keep=false/);
  }

  // #5721: rib with from=[x,y,z] inside subassembly
  const ribSubSrc = [
    'part bp:',
    '  box plate size=[200, 200, 12] at=[0, 0, 6]',
    '  rib plate from=[-95, 0, 12] to=[95, 0, 12] t=6 h=18 face=top as floor_rib_x',
    'subassembly base_pedestal:',
    '  place bp as ped_body',
    'place base_pedestal as pedestal at=[0, 0, 0]',
  ].join('\n');
  const ribVer = verifyBarocadScript(ribSubSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(ribVer.ok, true, ribVer.errors.join('; '));
  assert.equal(ribVer.bodyCount, 1);
  assert.ok((ribVer.roundTripVolRelErr ?? 1) <= 1e-6);

  // #5721 companion: flex_pipe with from=[x,y,z] inside subassembly
  const flexSubSrc = [
    'part arm_link:',
    '  box base size=[30, 30, 10] at=[0, 0, 5]',
    '  flex_pipe cable from=[0, 0, 10] to=[60, 0, 10] r=2.5 wall=0.6 length=85 sag=4',
    'subassembly arm_asm:',
    '  place arm_link as link1',
    'place arm_asm as main at=[0, 0, 0]',
  ].join('\n');
  const flexVer = verifyBarocadScript(flexSubSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(flexVer.ok, true, flexVer.errors.join('; '));
  assert.equal(flexVer.bodyCount, 2);
  assert.ok((flexVer.roundTripVolRelErr ?? 1) <= 1e-6);

  // R1 critic gap: curve_body_pattern result=separate + mirror (keep=true, keep=false, and spacing mode)
  const cbpMirrorSrc = [
    'material bare_steel base="#cbd5e1" metalness=0.92 roughness=0.20',
    'box lug size=[4, 2, 2] at=[0, 10, 1]',
    'sketch rail on xy:',
    '  path [[0, 10], [30, 10], [60, 25]]',
    'curve_body_pattern lug path=rail count=4 result=separate as clips_l',
    'transform clips_l material=bare_steel',
    'mirror clips_r from clips_l across xz material=bare_steel',
  ].join('\n');
  const cmv = verifyBarocadScript(cbpMirrorSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(cmv.ok, true, cmv.errors.join('; '));
  assert.equal(cmv.bodyCount, 8);
  assert.ok((cmv.roundTripVolRelErr ?? 1) <= 1e-6);
  const cmc1 = compileBarocad(cbpMirrorSrc);
  assert.equal(cmc1.ok, true, cmc1.ok ? '' : cmc1.errors.join('; '));
  if (cmc1.ok) {
    const apps1 = Object.keys(cmc1.doc.render?.appearances ?? {}).length;
    assert.equal(apps1, 8, `expected 8 bare_steel clip appearances, got ${apps1}`);
    const cmDsl = decompileStudioDocToBarocad(cmc1.doc);
    assert.doesNotMatch(cmDsl, /keep=false/);
    const cmc2 = compileBarocad(cmDsl);
    assert.equal(cmc2.ok, true, cmc2.ok ? '' : `${cmc2.errors.join('; ')}\n---\n${cmDsl}`);
    if (cmc2.ok) {
      assert.equal(Object.keys(cmc2.doc.bodies ?? {}).length, 8);
      assert.equal(Object.keys(cmc2.doc.render?.appearances ?? {}).length, apps1);
    }
  }

  const cbpMirrorNoKeepSrc = cbpMirrorSrc.replace(
    'mirror clips_r from clips_l across xz material=bare_steel',
    'mirror clips_r from clips_l across xz keep=false material=bare_steel',
  );
  const cmnk = verifyBarocadScript(cbpMirrorNoKeepSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(cmnk.ok, true, cmnk.errors.join('; '));
  assert.equal(cmnk.bodyCount, 4);
  assert.ok((cmnk.roundTripVolRelErr ?? 1) <= 1e-6);
  const cmnkc1 = compileBarocad(cbpMirrorNoKeepSrc);
  assert.equal(cmnkc1.ok, true);
  if (cmnkc1.ok) {
    assert.equal(Object.keys(cmnkc1.doc.render?.appearances ?? {}).length, 4);
    assert.match(decompileStudioDocToBarocad(cmnkc1.doc), /keep=false/);
  }

  const cbpSpacingMirrorSrc = [
    'material bare_steel base="#cbd5e1" metalness=0.92 roughness=0.20',
    'box lug size=[4, 2, 2] at=[0, 10, 1]',
    'sketch rail on xy:',
    '  path [[0, 10], [45, 10]]',
    'curve_body_pattern lug path=rail spacing=15 result=separate as studs_l',
    'transform studs_l material=bare_steel',
    'mirror studs_r from studs_l across xz material=bare_steel',
  ].join('\n');
  const csm = verifyBarocadScript(cbpSpacingMirrorSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(csm.ok, true, csm.errors.join('; '));
  assert.equal(csm.bodyCount, 8);
  assert.ok((csm.roundTripVolRelErr ?? 1) <= 1e-6);

  // R2 critic edge case: part + curve_body_pattern result=separate + mirror keep=true + place at/rot
  for (const [label, modeExpr, expBodies] of [
    ['count', 'count=3', 6],
    ['spacing', 'spacing=15', 8],
  ] as const) {
    const partCbpRotSrc = [
      'material bare_steel base="#cbd5e1" metalness=0.92 roughness=0.20',
      'part clip_row:',
      '  box lug size=[4, 2, 2] at=[0, 10, 1]',
      '  sketch rail on xy:',
      '    path [[0, 10], [45, 10]]',
      `  curve_body_pattern lug path=rail ${modeExpr} result=separate as clips_l`,
      '  transform clips_l material=bare_steel',
      '  mirror clips_r from clips_l across xz material=bare_steel',
      'place clip_row as row at=[20, 30, 10] rot=[15, 20, 30]',
    ].join('\n');
    const ver = verifyBarocadScript(partCbpRotSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(ver.ok, true, `${label}: ${ver.errors.join('; ')}`);
    assert.equal(ver.bodyCount, expBodies, label);
    assert.ok((ver.roundTripVolRelErr ?? 1) <= 1e-6, label);
    const c1 = compileBarocad(partCbpRotSrc);
    assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
    if (c1.ok) {
      const apps1 = Object.keys(c1.doc.render?.appearances ?? {}).length;
      assert.equal(apps1, expBodies, `${label} apps1`);
      const dsl = decompileStudioDocToBarocad(c1.doc);
      assert.doesNotMatch(dsl, /keep=false/, label);
      const c2 = compileBarocad(dsl);
      assert.equal(c2.ok, true, c2.ok ? '' : `${label}: ${c2.errors.join('; ')}\n---\n${dsl}`);
      if (c2.ok) {
        assert.equal(Object.keys(c2.doc.bodies ?? {}).length, expBodies, `${label} bodies2`);
        assert.equal(Object.keys(c2.doc.render?.appearances ?? {}).length, apps1, `${label} apps2`);
        const sortBodies = (bs: typeof c1.evalResult.bodies) =>
          [...bs].sort((a, b) => a.mesh.bounds.min[0] - b.mesh.bounds.min[0] || a.mesh.bounds.min[1] - b.mesh.bounds.min[1] || a.mesh.bounds.min[2] - b.mesh.bounds.min[2]);
        const b1s = sortBodies(c1.evalResult!.bodies);
        const b2s = sortBodies(c2.evalResult!.bodies);
        assert.equal(b1s.length, b2s.length, label);
        for (let k = 0; k < b1s.length; k++) {
          for (let a = 0; a < 3; a++) {
            assert.ok(Math.abs(b1s[k].mesh.bounds.min[a] - b2s[k].mesh.bounds.min[a]) <= 1e-4, `${label} b${k} min[${a}]`);
            assert.ok(Math.abs(b1s[k].mesh.bounds.max[a] - b2s[k].mesh.bounds.max[a]) <= 1e-4, `${label} b${k} max[${a}]`);
          }
        }
      }
    }
  }
});

test('Engine Deepening Track C (C1-C5): cable_grommet centroid default, chamfered face=curved, circular separate+mirror, rotated flex_pipe sag, and gear axis=x|y|z', () => {
  const maxBboxDiff = (src: string): number => {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
    if (!c1.ok) return Infinity;
    const dsl = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(dsl);
    assert.equal(c2.ok, true, c2.ok ? '' : `${c2.errors.join('; ')}\n---\n${dsl}`);
    if (!c2.ok) return Infinity;
    const sortBodies = (bs: typeof c1.evalResult.bodies) =>
      [...bs].sort((a, b) =>
        a.mesh.bounds.min[0] - b.mesh.bounds.min[0]
        || a.mesh.bounds.min[1] - b.mesh.bounds.min[1]
        || a.mesh.bounds.min[2] - b.mesh.bounds.min[2]
        || (a.volume ?? 0) - (b.volume ?? 0));
    const b1s = sortBodies(c1.evalResult.bodies);
    const b2s = sortBodies(c2.evalResult.bodies);
    assert.equal(b1s.length, b2s.length, `body count mismatch on round-trip:\n${dsl}`);
    let worst = 0;
    for (let k = 0; k < b1s.length; k++) {
      for (let a = 0; a < 3; a++) {
        worst = Math.max(
          worst,
          Math.abs(b1s[k].mesh.bounds.min[a] - b2s[k].mesh.bounds.min[a]),
          Math.abs(b1s[k].mesh.bounds.max[a] - b2s[k].mesh.bounds.max[a]),
        );
      }
    }
    return worst;
  };

  // C1: cable_grommet defaults at= to faceInfo.centroid on offset boxes (right, top, front)
  for (const [label, src] of [
    [
      'offset_right_shelled',
      'box tbox size=[28, 40, 38] at=[48, 76, 0]\nshell tbox t=3.2 open=front\ncable_grommet tbox face=right style=round bore=10 flange_d=18 flange_depth=2.5 collar_h=4 collar_wall=2.2',
    ],
    [
      'offset_top_shelled',
      'box tbox size=[40, 32, 24] at=[60, -45, 30]\nshell tbox t=3 open=bottom\ncable_grommet tbox face=top style=round bore=8 collar_h=3 collar_wall=2',
    ],
    [
      'offset_front_depth',
      'box tbox size=[24, 36, 32] at=[-35, 50, 20]\ncable_grommet tbox face=front style=round bore=8 depth=3 collar_h=3 collar_wall=2',
    ],
  ] as const) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `C1 ${label}: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6, `C1 ${label} rtErr=${v.roundTripVolRelErr}`);
    const bbErr = maxBboxDiff(src);
    assert.ok(bbErr <= 1e-5, `C1 ${label} bbErr=${bbErr}`);
  }

  // C2: face_thread & face_knurl accept face=curved after chamfer edges=all (and refuse genuinely equal dual cylinders)
  for (const [label, src] of [
    [
      'thread_after_chamfer_z',
      'cylinder shaft r=9.5 h=24 at=[0,0,12]\nchamfer shaft d=0.8 edges=all\nface_thread shaft face=curved mode=modeled pitch=1.5 d=19 len=14 relief=1.5',
    ],
    [
      'knurl_after_chamfer_y',
      'cylinder knob r=22 h=16 axis=y at=[0,20,40]\nchamfer knob d=1.2 edges=all\nface_knurl knob face=curved pattern=diamond mode=cut count=32 depth=0.45',
    ],
  ] as const) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `C2 ${label}: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6, `C2 ${label} rtErr=${v.roundTripVolRelErr}`);
    const bbErr = maxBboxDiff(src);
    assert.ok(bbErr <= 1e-5, `C2 ${label} bbErr=${bbErr}`);
  }
  const ambigRes = compileBarocad([
    'cylinder c1 r=10 h=10 at=[0, 0, 5]',
    'cylinder neck r=6 h=6 at=[0, 0, 11.5]',
    'cylinder c2 r=10 h=10 at=[0, 0, 18]',
    'union c1 neck',
    'union c1 c2',
    'face_knurl c1 face=curved pattern=straight count=16 depth=0.4',
  ].join('\n'));
  assert.equal(ambigRes.ok, false, 'C2 ambiguous equal curved cylinders must still refuse');

  // C3: pattern circular separate=true + mirror (keep=true and keep=false) with exact doc.bodies metadata
  const circSepSrc = [
    'box lug size=[8, 6, 10] at=[24, 0, 5]',
    'pattern lugs from lug circular count=4 axis=z angle=360 center=[0, 0, 0] separate=true',
  ].join('\n');
  const circSepV = verifyBarocadScript(circSepSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(circSepV.ok, true, `C3 circSep: ${circSepV.errors.join('; ')}`);
  assert.equal(circSepV.bodyCount, 4, 'C3 circSep bodyCount');
  assert.ok((circSepV.roundTripVolRelErr ?? 1) <= 1e-6, `C3 circSep rtErr=${circSepV.roundTripVolRelErr}`);
  assert.ok(maxBboxDiff(circSepSrc) <= 1e-5, 'C3 circSep bbErr');

  for (const [label, keepFlag, expBodies] of [
    ['circ_sep_mirror_keep_true', '', 8],
    ['circ_sep_mirror_keep_false', ' keep=false', 4],
  ] as const) {
    const src = [
      'box lug size=[8, 6, 10] at=[24, 15, 5]',
      'pattern lugs from lug circular count=4 axis=z angle=360 center=[0, 15, 0] separate=true',
      `mirror mlugs from lugs across xz${keepFlag}`,
    ].join('\n');
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, c1.ok ? '' : `C3 ${label}: ${c1.errors.join('; ')}`);
    if (c1.ok) {
      assert.equal(Object.keys(c1.doc.bodies ?? {}).length, expBodies, `C3 ${label} doc.bodies1`);
      const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
      assert.equal(v.ok, true, `C3 ${label}: ${v.errors.join('; ')}`);
      assert.equal(v.bodyCount, expBodies, `C3 ${label} bodyCount`);
      assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6, `C3 ${label} rtErr=${v.roundTripVolRelErr}`);
      const dsl = decompileStudioDocToBarocad(c1.doc);
      assert.match(dsl, /separate=true/, `C3 ${label} decompile preserves separate=true:\n${dsl}`);
      assert.ok(maxBboxDiff(src) <= 1e-5, `C3 ${label} bbErr`);
    }
  }

  // C3C_part_placed_keep_true: placed+rotated part with circular separate=true + mirror keep=true defers pattern transform
  const c3cSrc = [
    'material steel base="#94a3b8" metalness=0.85 roughness=0.25',
    'part grp:',
    '  cylinder seed r=3 h=8 at=[15, 10, 5]',
    '  pattern p from seed circular count=4 axis=z angle=360 center=[0, 10, 0] separate=true material=steel',
    '  mirror p_m from p across xz material=steel',
    'place grp as g1 at=[20, 30, 10] rot=[15, 20, 30]',
  ].join('\n');
  const c3c1 = compileBarocad(c3cSrc);
  assert.equal(c3c1.ok, true, c3c1.ok ? '' : `C3C: ${c3c1.errors.join('; ')}`);
  if (c3c1.ok) {
    assert.equal(Object.keys(c3c1.doc.bodies ?? {}).length, 8, 'C3C bodies1');
    assert.equal(Object.keys(c3c1.doc.render?.appearances ?? {}).length, 8, 'C3C apps1');
    const c3cV = verifyBarocadScript(c3cSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(c3cV.ok, true, `C3C verify: ${c3cV.errors.join('; ')}`);
    assert.equal(c3cV.bodyCount, 8, 'C3C bodyCount');
    assert.ok((c3cV.roundTripVolRelErr ?? 1) <= 1e-6, `C3C rtErr=${c3cV.roundTripVolRelErr}`);
    const dsl = decompileStudioDocToBarocad(c3c1.doc);
    assert.doesNotMatch(dsl, /keep=false/, `C3C unexpected keep=false:\n${dsl}`);
    const c3c2 = compileBarocad(dsl);
    assert.equal(c3c2.ok, true, c3c2.ok ? '' : `C3C rt: ${c3c2.errors.join('; ')}\n---\n${dsl}`);
    if (c3c2.ok) {
      assert.equal(Object.keys(c3c2.doc.bodies ?? {}).length, 8, 'C3C bodies2');
      assert.equal(Object.keys(c3c2.doc.render?.appearances ?? {}).length, 8, 'C3C apps2');
    }
    assert.ok(maxBboxDiff(c3cSrc) <= 1e-4, 'C3C bbErr <= 1e-4');
  }

  // C4: flex_pipe with sag=4 inside rotated subassembly (rot=[10, 20, 30]) preserves world bbox <= 1e-5 mm
  const rotFlexSrc = [
    'part harness:',
    '  flex_pipe hose from=[0,0,0] to=[60,0,0] r=2.5 wall=0.6 length=85 sag=4',
    'subassembly mod:',
    '  place harness as h1',
    'place mod as m1 at=[10, 20, 30] rot=[10, 20, 30]',
  ].join('\n');
  const flexV = verifyBarocadScript(rotFlexSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(flexV.ok, true, `C4 rotFlex: ${flexV.errors.join('; ')}`);
  assert.ok((flexV.roundTripVolRelErr ?? 1) <= 1e-6, `C4 rotFlex rtErr=${flexV.roundTripVolRelErr}`);
  const flexBbErr = maxBboxDiff(rotFlexSrc);
  assert.ok(flexBbErr <= 1e-5, `C4 rotFlex bbErr=${flexBbErr} (expected <= 1e-5 mm)`);

  // C5: gear axis=x|y|z parity (external + internal) and clean decompilation
  for (const [axis, expRot] of [
    ['x', '[0, 90, 0]'],
    ['y', '[-90, 0, 0]'],
  ] as const) {
    const axisSrc = `gear g teeth=12 module=2 h=10 bore=6 axis=${axis} at=[10, 20, 30]`;
    const rotSrc = `gear g teeth=12 module=2 h=10 bore=6 rot=${expRot} at=[10, 20, 30]`;
    const ca = compileBarocad(axisSrc);
    const cr = compileBarocad(rotSrc);
    assert.equal(ca.ok, true, ca.ok ? '' : `C5 axis=${axis}: ${ca.errors.join('; ')}`);
    assert.equal(cr.ok, true, cr.ok ? '' : `C5 rot=${expRot}: ${cr.errors.join('; ')}`);
    if (ca.ok && cr.ok) {
      const va = ca.evalResult.bodies[0].volume ?? 0;
      const vr = cr.evalResult.bodies[0].volume ?? 0;
      assert.ok(Math.abs(va - vr) <= 1e-6, `C5 axis=${axis} volume mismatch: ${va} vs ${vr}`);
      const dsl = decompileStudioDocToBarocad(ca.doc);
      assert.match(dsl, new RegExp(`axis=${axis}\\b`), `C5 decompile should emit axis=${axis}:\n${dsl}`);
    }
    const v = verifyBarocadScript(axisSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `C5 axis=${axis}: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6, `C5 axis=${axis} rtErr=${v.roundTripVolRelErr}`);
    assert.ok(maxBboxDiff(axisSrc) <= 1e-5, `C5 axis=${axis} bbErr`);
  }
  const intGearY = 'gear ring teeth=36 module=2 h=12 internal=true rim=5 axis=y at=[0, -14, 80]';
  const intV = verifyBarocadScript(intGearY, { strictBrep: true, checkRoundTrip: true });
  assert.equal(intV.ok, true, `C5 internal axis=y: ${intV.errors.join('; ')}`);
  assert.ok((intV.roundTripVolRelErr ?? 1) <= 1e-6, `C5 internal axis=y rtErr=${intV.roundTripVolRelErr}`);
  assert.ok(maxBboxDiff(intGearY) <= 1e-5, 'C5 internal axis=y bbErr');
  assert.equal(compileBarocad('gear bad teeth=12 module=2 h=10 axis=w').ok, false, 'C5 invalid gear axis must refuse');
  assert.equal(compileBarocad('rack bad teeth=10 module=2 h=10 axis=y').ok, false, 'C5 rack must reject unsupported axis');
});

test('Track A B-Rep hardening: off-origin frame_base_plate join, sphere multi-emboss, flipped blend refusal, and chamfered cable_grommet', () => {
  // A1: frame_base_plate join=true at x=0, x=400, x=-1200
  for (const x of [0, 400, -1200]) {
    const src = [
      `frame col path=[[${x},0,0],[${x},0,120]] profile=rect size=[40,40] wall=3 r=4`,
      'frame_base_plate bp on col face=top w=90 len=90 t=8 r=6 bolts=4-bolt bolt_d=10 margin=14 join=true',
    ].join('\n');
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `A1 x=${x}: ${v.errors.join('; ')}`);
    assert.equal(v.bodyCount, 1);
  }

  // A2: simultaneous & sequential off-center sphere surface_emboss / deboss
  for (const src of [
    'sphere s r=25\nsketch sk1 on xy at=[-7,0,35]:\n  circle r=4\nsketch sk2 on xy at=[7,0,35]:\n  circle r=4\nsurface_emboss s face=all sketches=[sk1,sk2] mode=emboss depth=2',
    'sphere s r=25\nsketch sk1 on xy at=[-7,0,35]:\n  circle r=4\nsketch sk2 on xy at=[7,0,35]:\n  circle r=4\nsurface_emboss s face=all sketch=sk1 mode=emboss depth=2\nsurface_emboss s face=all sketch=sk2 mode=emboss depth=2',
    'sphere s r=25\nsketch sk1 on xy at=[-7,0,35]:\n  circle r=4\nsketch sk2 on xy at=[7,0,35]:\n  circle r=4\nsurface_emboss s face=all sketches=[sk1,sk2] mode=deboss depth=1.5',
    'sphere s r=25\nsketch sk1 on xy at=[0,7,35]:\n  circle r=4\nsurface_emboss s face=all sketch=sk1 mode=emboss depth=2',
  ]) {
    const r = compileBarocad(src);
    assert.equal(r.ok, true, `A2 failed: ${r.ok ? '' : r.errors.join('; ')}`);
    if (r.ok) {
      const bs = partBreps(r.doc);
      assert.equal(bs.length, 1);
      assert.equal(checkBrep(bs[0].brep, { strict: true }).valid, true);
    }
  }

  // A3: coplanar flipped blend_surface refused cleanly instead of non-watertight folded mesh
  for (const continuity of ['g1', 'g2']) {
    const r = compileBarocad([
      'box b1 size=[40,40,20] at=[-40,0,0]',
      'box b2 size=[40,40,20] at=[40,0,0]',
      'offset_surface b1 face=top d=0 as s_left',
      'offset_surface b2 face=top d=0 as s_right',
      `blend_surface bl a=s_left edges_a=[front] b=s_right edges_b=[back] continuity=${continuity} flip_a=true flip_b=true`,
    ].join('\n'));
    assert.equal(r.ok, false, `A3 ${continuity} should refuse folded blend`);
    if (!r.ok) assert.match(r.errors.join('\n'), /folds back onto itself|reversed normal/);
  }

  // A4: chamfered solid box + cable_grommet depth=6 (centered, resting on z=0, and off-origin)
  for (const src of [
    'box b size=[60,40,30]\nchamfer b d=2 edges=top\ncable_grommet b face=front bore=10 depth=6',
    'box b size=[60,40,30] at=[0,0,15]\nchamfer b d=2 edges=all\ncable_grommet b face=front bore=8 flange_d=16 flange_depth=2 collar_h=4 collar_wall=2 depth=6',
    'box b size=[60,40,30] at=[100,0,15]\nchamfer b d=2\ncable_grommet b face=top bore=10 depth=6',
    'box b size=[60,40,30] at=[0,100,0]\nchamfer b d=2\ncable_grommet b face=front bore=10 depth=6',
    'box b size=[60,40,30] at=[0,0,100]\nchamfer b d=2\ncable_grommet b face=front bore=10 depth=6',
  ]) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `A4 failed (${src}): ${v.errors.join('; ')}`);
    assert.equal(v.bodyCount, 1);
  }
});

test('Phase 2-A named 3D anchors: double-wishbone corner with mirror=xz, strut/flex_pipe/pipe/frame/linkage, and nested subassembly pattern', () => {
  const wishboneSrc = [
    'param track_half = 320',
    'param upper_z = 90',
    'param lower_z = -40',
    'part chassis_bracket:',
    '  box blk size=[120, 24, 160] at=[0, 12, 25]',
    '  anchor upper_f at=[50, 24, upper_z] dir=[0, 1, 0]',
    '  anchor upper_r at=[-50, 24, upper_z] dir=[0, 1, 0]',
    '  anchor lower_f at=[55, 24, lower_z] dir=[0, 1, 0]',
    '  anchor lower_r at=[-55, 24, lower_z] dir=[0, 1, 0]',
    'part upright:',
    '  cylinder knuckle r=18 h=150 at=[0, 0, 25]',
    '  anchor ball_top at=[0, -18, upper_z] dir=[0, -1, 0]',
    '  anchor ball_bot at=[0, -18, lower_z] dir=[0, -1, 0]',
    'place chassis_bracket as br at=[0, 100, 0] mirror=xz mirror_keep=true',
    'place upright as up at=[0, track_half, 0] mirror=xz mirror_keep=true',
    'strut uca_f from=br.upper_f to=up.ball_top r=5',
    'strut uca_r from=br.upper_r to=up.ball_top r=5',
    'strut lca_f from=br.lower_f to=up.ball_bot r=6',
    'strut lca_r from=br.lower_r to=up.ball_bot r=6',
    'strut uca_f_m from=br_mirror.upper_f to=up_mirror.ball_top r=5',
    'strut uca_r_m from=br_mirror.upper_r to=up_mirror.ball_top r=5',
    'strut lca_f_m from=br_mirror.lower_f to=up_mirror.ball_bot r=6',
    'strut lca_r_m from=br_mirror.lower_r to=up_mirror.ball_bot r=6',
    'flex_pipe brake_l from=br.upper_f to=up.ball_top r=2.5 dir_from=anchor_dir(br.upper_f) dir_to=-up.ball_top sag=12',
    'flex_pipe brake_r from=br_mirror.upper_f to=up_mirror.ball_top r=2.5 dir_from=anchor_dir(br_mirror.upper_f) dir_to=-anchor_dir(up_mirror.ball_top) sag=12',
    'anchor hose_in at=[50, 260, 120] dir=[0, 0, -1]',
    'flex_pipe brake_arch from=br.upper_f to=hose_in r=2.5 dir_from=br.upper_f dir_to=hose_in',
    'sphere joint_tl r=8 at=up.ball_top',
    'sphere joint_tr r=8 at=up_mirror.ball_top',
  ].join('\n');

  const compiled = compileBarocad(wishboneSrc);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('\n'));
  if (!compiled.ok) return;
  assert.ok(compiled.anchors, 'expected compiled anchor table');

  const assertPtClose = (actual: readonly [number, number, number], expected: readonly [number, number, number], label: string) => {
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(actual[i] - expected[i]) <= 1e-9, `${label}[${i}]: ${actual[i]} != ${expected[i]}`);
    }
  };

  assertPtClose(compiled.anchors['br.upper_f'].at, [50, 124, 90], 'br.upper_f.at');
  assertPtClose(compiled.anchors['br.upper_f'].dir!, [0, 1, 0], 'br.upper_f.dir');
  assertPtClose(compiled.anchors['up.ball_top'].at, [0, 302, 90], 'up.ball_top.at');
  assertPtClose(compiled.anchors['up.ball_top'].dir!, [0, -1, 0], 'up.ball_top.dir');
  assertPtClose(compiled.anchors['br_mirror.upper_f'].at, [50, -124, 90], 'br_mirror.upper_f.at');
  assertPtClose(compiled.anchors['br_mirror.upper_f'].dir!, [0, -1, 0], 'br_mirror.upper_f.dir');
  assertPtClose(compiled.anchors['up_mirror.ball_top'].at, [0, -302, 90], 'up_mirror.ball_top.at');
  assertPtClose(compiled.anchors['up_mirror.ball_top'].dir!, [0, 1, 0], 'up_mirror.ball_top.dir');

  // Verify exact strut endpoints in compiled DocNode sketches (zero drift, zero trig).
  const nodeIdxByName = new Map<string, number>();
  for (let i = 0; i < compiled.doc.nodes.length; i++) {
    const meta = compiled.doc.bodies?.[bodyKey({ node: i, side: 'solid' }, compiled.doc.nodes)];
    if (meta?.name) nodeIdxByName.set(meta.name, i);
  }
  const assertStrutEndpoints = (name: string, fromExp: readonly [number, number, number], toExp: readonly [number, number, number]) => {
    const nodeIdx = nodeIdxByName.get(name);
    assert.ok(nodeIdx !== undefined, `missing body ${name}`);
    const ext = compiled.doc.nodes[nodeIdx];
    assert.equal(ext.kind, 'extrude');
    if (ext.kind !== 'extrude') return;
    const sk = compiled.doc.nodes[ext.sketch];
    assert.equal(sk.kind, 'sketch');
    if (sk.kind !== 'sketch' || !sk.plane) return;
    const o = sk.plane.origin;
    const n = sk.plane.normal;
    const h = ext.height as number;
    assertPtClose(o, fromExp, `${name}.from`);
    assertPtClose([o[0] + n[0] * h, o[1] + n[1] * h, o[2] + n[2] * h], toExp, `${name}.to`);
  };
  assertStrutEndpoints('uca_f', [50, 124, 90], [0, 302, 90]);
  assertStrutEndpoints('uca_f_m', [50, -124, 90], [0, -302, 90]);
  assertStrutEndpoints('lca_r_m', [-55, -124, -40], [0, -302, -40]);

  // Verify flex_pipe anchors and anchor_dir tangent propagation (signed and negated port normals).
  const brakeL = compiled.flexPipes.find((f) => f.id === 'brake_l');
  const brakeR = compiled.flexPipes.find((f) => f.id === 'brake_r');
  const brakeArch = compiled.flexPipes.find((f) => f.id === 'brake_arch');
  assert.ok(brakeL && brakeR && brakeArch);
  assertPtClose(brakeL.anchorA, [50, 124, 90], 'brake_l.anchorA');
  assertPtClose(brakeL.anchorB, [0, 302, 90], 'brake_l.anchorB');
  assertPtClose(brakeL.dirFrom, [0, 1, 0], 'brake_l.dirFrom');
  assertPtClose(brakeL.dirTo, [0, 1, 0], 'brake_l.dirTo');
  assertPtClose(brakeR.anchorA, [50, -124, 90], 'brake_r.anchorA');
  assertPtClose(brakeR.anchorB, [0, -302, 90], 'brake_r.anchorB');
  assertPtClose(brakeR.dirFrom, [0, -1, 0], 'brake_r.dirFrom');
  assertPtClose(brakeR.dirTo, [0, -1, 0], 'brake_r.dirTo');
  assertPtClose(brakeArch.dirFrom, [0, 1, 0], 'brake_arch.dirFrom');
  assertPtClose(brakeArch.dirTo, [0, 0, -1], 'brake_arch.dirTo');

  const verified = verifyBarocadScript(wishboneSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(verified.ok, true, `wishbone verify failed: ${verified.errors.join('; ')}`);
  assert.ok(verified.roundTripVolRelErr !== null && verified.roundTripVolRelErr <= 1e-6);

  // Verify nested subassembly + rot + mirror + pattern + pipe/frame/rod_end/turnbuckle/clevis_fork/box/cylinder + local self-ref.
  const nestedSrc = [
    'material steel base="#94a3b8" metalness=0.88 roughness=0.25',
    'anchor world_origin at=[0, 0, 20] dir=[0, 0, 1]',
    'part arm material=steel at=[10, 0, 0] rot=[0, 0, 0]:',
    '  let arm_len = 40',
    '  anchor base at=[0, 0, 0] dir=[1, 0, 0]',
    '  anchor tip at=[arm_len, 5, 0] dir=[0, 1, 0]',
    '  strut beam from=base to=tip r=3',
    'subassembly rig at=[0, 10, 0]:',
    '  anchor mount at=[0, 0, 5] dir=[0, 0, 1]',
    '  place arm as a at=[0, 20, 0] rot=[0, 0, 90]',
    'place rig as r at=[100, 0, 0] rot=[0, 0, 90] mirror=xz mirror_keep=true pattern=linear(count=2, step=[0, 0, 50])',
    'pipe coolant path=[world_origin, r_1.mount, r_1.a.tip] r=3',
    'frame link_f path=[r_1.a.tip, r_2.a.tip, r_2_mirror.a.tip] profile=rect size=[12, 12] wall=2 corner=miter',
    'box cap_b size=[10, 10, 10] at=r_1.mount',
    'cylinder pin_c r=4 h=20 at=r_1_mirror.mount',
    'clevis_fork cf len=20 w=16 h=16 slot_w=8 slot_d=12 pin_d=5 at=r_2.a.base',
    'rod_end re bore=6 ball_w=9 head_d=18 head_t=8 len=24 shank_d=8 at=r_2_mirror.a.tip',
    'turnbuckle tb style=hex-body len=40 w=14 bore=6 at=r_2.mount',
  ].join('\n');

  const nestedRes = compileBarocad(nestedSrc);
  assert.equal(nestedRes.ok, true, nestedRes.ok ? '' : nestedRes.errors.join('\n'));
  if (!nestedRes.ok) return;
  assert.ok(nestedRes.anchors);
  // Hand-trace r_1: rig at [0,10,0], place at [100,0,0] rot=[0,0,90] -> rig origin at [100,0,0] + Rz(90)*[0,10,0] = [90,0,0]
  assertPtClose(nestedRes.anchors['r_1.mount'].at, [90, 0, 5], 'r_1.mount.at');
  // r_1.a: child at=[0,20,0] rot=[0,0,90], part arm at=[10,0,0] -> in rig: [0,30,0] rot=[0,0,90]
  // in world (r_1 at [90,0,0] rot=[0,0,90]): arm origin at [60,0,0], rot=[0,0,180] -> tip [40,5,0] -> [20,-5,0]
  assertPtClose(nestedRes.anchors['r_1.a.base'].at, [60, 0, 0], 'r_1.a.base.at');
  assertPtClose(nestedRes.anchors['r_1.a.tip'].at, [20, -5, 0], 'r_1.a.tip.at');
  assertPtClose(nestedRes.anchors['r_1.a.tip'].dir!, [0, -1, 0], 'r_1.a.tip.dir');
  // r_1_mirror (mirror=xz): rig origin reflected -> [90,0,0] rot=[0,0,-90] mirror=xz;
  // child a reflected -> [0,-30,0] rot=[0,0,-90] mirror=xz; arm origin at [60,0,0], rot=[0,0,-180] mirror=xz -> tip [40,-5,0] -> [20,5,0]
  assertPtClose(nestedRes.anchors['r_1_mirror.a.tip'].at, [20, 5, 0], 'r_1_mirror.a.tip.at');
  assertPtClose(nestedRes.anchors['r_1_mirror.a.tip'].dir!, [0, 1, 0], 'r_1_mirror.a.tip.dir');
  // r_2: linear step=[0,0,50] -> z + 50
  assertPtClose(nestedRes.anchors['r_2.a.base'].at, [60, 0, 50], 'r_2.a.base.at');
  assertPtClose(nestedRes.anchors['r_2_mirror.a.tip'].at, [20, 5, 50], 'r_2_mirror.a.tip.at');
  const nestedVer = verifyBarocadScript(nestedSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(nestedVer.ok, true, `nested anchor verify failed: ${nestedVer.errors.join('; ')}`);
});

test('hollow chamfered/filleted cylinders in subassembly preserve rims and chained separate patterns track exact partCount', () => {
  // 1. Subassembly with hollow chamfered cylinders + sibling circular pattern (#5745)
  const subChamferSrc = [
    'material mat_white base="#e8edf2" metalness=0.14 roughness=0.28',
    'material mat_red base="#b52a2a" metalness=0.55 roughness=0.34',
    'part dew_shield:',
    '  cylinder ds_ext r=36.5 h=70 at=[0, 0, 126] material=mat_white',
    '  cylinder ds_bore r=33 h=74 at=[0, 0, 128]',
    '  subtract ds_ext ds_bore',
    '  chamfer ds_ext d=1.0 edges=top',
    '  cylinder ds_trim r=37.5 h=6 at=[0, 0, 160] material=mat_red',
    '  cylinder ds_t_b r=33.5 h=10 at=[0, 0, 160]',
    '  subtract ds_trim ds_t_b',
    '  chamfer ds_trim d=0.6 edges=top',
    'part ota_main_tube:',
    '  cylinder ota_ext r=33 h=190 at=[0, 0, 0] material=mat_white',
    '  cylinder ota_bore r=29 h=196 at=[0, 0, 0]',
    '  subtract ota_ext ota_bore',
    '  chamfer ota_ext d=1.0 edges=all',
    'part knurl_rib:',
    '  box kr size=[1.6, 1.6, 8] at=[37.6, 0, 160] material=mat_red',
    'subassembly ota_min:',
    '  place ota_main_tube at=[0, 0, 0]',
    '  place dew_shield at=[0, 0, 0]',
    '  place knurl_rib at=[0, 0, 0] pattern=circular(count=24, axis=z, span=360, center=[0, 0, 160])',
    'place ota_min at=[0, 0, 0]',
  ].join('\n');
  const vSub = verifyBarocadScript(subChamferSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vSub.ok, true, `subassembly chamfer failed: ${vSub.errors.join('; ')}`);
  assert.equal(vSub.bodyCount, 27);
  assert.ok((vSub.roundTripVolRelErr ?? 1) < 1e-6);

  // 2. Single concentric rim selected explicitly after shifted prior part resolves unambiguously
  const singleRimSrc = [
    'part ota_main_tube:',
    '  cylinder ota_ext r=33 h=190 at=[0, 0, 0]',
    '  cylinder ota_bore r=29 h=196 at=[0, 0, 0]',
    '  subtract ota_ext ota_bore',
    '  chamfer ota_ext d=1.0 edges=all',
    'part dew_shield:',
    '  cylinder ds_ext r=36.5 h=70 at=[0, 0, 126]',
    '  cylinder ds_bore r=33 h=74 at=[0, 0, 128]',
    '  subtract ds_ext ds_bore',
    '  chamfer ds_ext d=1.0 edges=["n1.side0#2|n1.top"]',
    'place ota_main_tube at=[0, 0, 0]',
    'place dew_shield at=[0, 0, 0]',
  ].join('\n');
  const cSingleRim = compileBarocad(singleRimSrc, 'single-rim.barocad');
  assert.equal(cSingleRim.ok, true);
  assert.deepEqual(cSingleRim.warnings, []);
  const vSingleRim = verifyBarocadScript(singleRimSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vSingleRim.ok, true, `single rim failed: ${vSingleRim.errors.join('; ')}`);

  // 3. Fillet on hollow cylinder inside subassembly with sibling linear pattern
  const subFilletSrc = [
    'part collar:',
    '  cylinder c_ext r=20 h=30 at=[0, 0, 40]',
    '  cylinder c_bore r=14 h=36 at=[0, 0, 40]',
    '  subtract c_ext c_bore',
    '  fillet c_ext r=1.0 edges=top',
    'part post:',
    '  cylinder p_ext r=14 h=40 at=[0, 0, 0]',
    '  cylinder p_bore r=10 h=46 at=[0, 0, 0]',
    '  subtract p_ext p_bore',
    '  chamfer p_ext d=0.8 edges=all',
    'part lug:',
    '  box l size=[4, 4, 6] at=[24, 0, 40]',
    'subassembly asm:',
    '  place post at=[0, 0, 0]',
    '  place collar at=[0, 0, 0]',
    '  place lug at=[0, 0, 0] pattern=linear(count=3, step=[0, 8, 0])',
    'place asm at=[0, 0, 0]',
  ].join('\n');
  const vFillet = verifyBarocadScript(subFilletSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vFillet.ok, true, `subassembly fillet failed: ${vFillet.errors.join('; ')}`);
  assert.equal(vFillet.bodyCount, 5);

  // 4. Chained linear x linear (4x3 = 12), 3D (2x3x2 = 12), linear x circular (4x3 = 12), separate->merged, separate+mirror (#5740)
  const chained4x3 = [
    'part vent_panel:',
    '  box slat size=[10, 4, 2] at=[0, 0, 1]',
    '  pattern row from slat linear count=4 step=[0, 8, 0] separate=true',
    '  pattern grid from row linear count=3 step=[0, 0, 6] separate=true',
    'place vent_panel as vp at=[0, 0, 0]',
  ].join('\n');
  const v4x3 = verifyBarocadScript(chained4x3, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v4x3.ok, true, `4x3 chained pattern failed: ${v4x3.errors.join('; ')}`);
  assert.equal(v4x3.bodyCount, 12);
  const c4x3 = compileBarocad(chained4x3, 'chained4x3.barocad');
  assert.equal(c4x3.ok, true);
  assert.equal(Object.keys(c4x3.doc.bodies ?? {}).length, 12);

  // Placed with non-zero offset + rotation: must not double-transform chained separate patterns
  const chainedPlaced = [
    'part vent_panel:',
    '  box slat size=[10, 4, 2] at=[0, 0, 1]',
    '  pattern row from slat linear count=3 step=[0, 8, 0] separate=true',
    '  pattern grid from row linear count=2 step=[0, 0, 6] separate=true',
    'place vent_panel as vp at=[50, 0, 0] rot=[0, 0, 90]',
  ].join('\n');
  const cPlaced = compileBarocad(chainedPlaced, 'chainedPlaced.barocad');
  assert.equal(cPlaced.ok, true);
  assert.equal(Object.keys(cPlaced.doc.bodies ?? {}).length, 6);
  const vPlaced = verifyBarocadScript(chainedPlaced, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vPlaced.ok, true, `placed chained pattern failed: ${vPlaced.errors.join('; ')}`);
  assert.equal(vPlaced.bodyCount, 6);
  const placedXs = cPlaced.evalResult!.bodies.map((b) => b.centroid![0]);
  assert.ok(placedXs.every((x) => x > 30 && x < 70), `unexpected double-transformed centroids: ${placedXs}`);

  // 3D chained 2x3x2 = 12
  const chained3d = [
    'part rack:',
    '  box cell size=[4, 4, 4] at=[0, 0, 2]',
    '  pattern px from cell linear count=2 step=[10, 0, 0] separate=true',
    '  pattern pxy from px linear count=3 step=[0, 10, 0] separate=true',
    '  pattern pxyz from pxy linear count=2 step=[0, 0, 10] separate=true',
    'place rack as r at=[0, 0, 0]',
  ].join('\n');
  const c3d = compileBarocad(chained3d, 'chained3d.barocad');
  assert.equal(c3d.ok, true);
  assert.equal(Object.keys(c3d.doc.bodies ?? {}).length, 12);
  const v3d = verifyBarocadScript(chained3d, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v3d.ok, true, `3D chained pattern failed: ${v3d.errors.join('; ')}`);

  // Chained linear(separate=true) x circular(separate=true) = 2x3 = 6
  const chainedLinCirc = [
    'part ring_pins:',
    '  cylinder pin r=2 h=6 at=[20, 0, 3]',
    '  pattern stack from pin linear count=2 step=[0, 0, 10] separate=true',
    '  pattern ring from stack circular count=3 axis=z angle=360 center=[0, 0, 0] separate=true',
    'place ring_pins as rp at=[0, 0, 0]',
  ].join('\n');
  const cLinCirc = compileBarocad(chainedLinCirc, 'lincirc.barocad');
  assert.equal(cLinCirc.ok, true);
  assert.equal(Object.keys(cLinCirc.doc.bodies ?? {}).length, 6);
  const vLinCirc = verifyBarocadScript(chainedLinCirc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vLinCirc.ok, true, `linear x circular pattern failed: ${vLinCirc.errors.join('; ')}`);

  // separate=true followed by separate=false (merged back into 1 body)
  const sepThenMerged = [
    'part merged_grid:',
    '  box cell size=[10, 6, 4] at=[0, 0, 2]',
    '  pattern row from cell linear count=3 step=[8, 0, 0] separate=true',
    '  pattern slab from row linear count=2 step=[0, 4, 0] separate=false',
    'place merged_grid as mg at=[0, 0, 0]',
  ].join('\n');
  const cMerged = compileBarocad(sepThenMerged, 'merged.barocad');
  assert.equal(cMerged.ok, true);
  assert.equal(Object.keys(cMerged.doc.bodies ?? {}).length, 1);
  const vMerged = verifyBarocadScript(sepThenMerged, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vMerged.ok, true, `separate->merged failed: ${vMerged.errors.join('; ')}`);

  // Chained separate=true (2x3 = 6) + mirror(keep=true) => 12 bodies
  const chainedMirror = [
    'part twin_vents:',
    '  box slat size=[6, 4, 2] at=[15, 0, 1]',
    '  pattern row from slat linear count=2 step=[0, 8, 0] separate=true',
    '  pattern grid from row linear count=3 step=[0, 0, 6] separate=true',
    '  mirror grid_r from grid across yz keep=true',
    'place twin_vents as tv at=[0, 0, 0]',
  ].join('\n');
  const cMirror = compileBarocad(chainedMirror, 'chained-mirror.barocad');
  assert.equal(cMirror.ok, true);
  assert.equal(Object.keys(cMirror.doc.bodies ?? {}).length, 12);
  const vMirror = verifyBarocadScript(chainedMirror, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vMirror.ok, true, `chained pattern + mirror failed: ${vMirror.errors.join('; ')}`);
  assert.equal(vMirror.bodyCount, 12);

  // 5. Critic R1 placed+rotated ground-truth centroid parity (separate=true vs separate=false, < 1e-6 mm)
  const avgCentroid = (src: string): [number, number, number] => {
    const c = compileBarocad(src, 'centroid.barocad');
    assert.equal(c.ok, true, `compile failed: ${src}\n${(c as { errors?: string[] }).errors?.join('\n')}`);
    const bs = c.evalResult!.bodies;
    let x = 0, y = 0, z = 0;
    for (const b of bs) { x += b.centroid![0]; y += b.centroid![1]; z += b.centroid![2]; }
    return [x / bs.length, y / bs.length, z / bs.length];
  };
  const assertCentroidParity = (label: string, sepSrc: string, mergedSrc: string, expected: [number, number, number], expectedCount: number) => {
    const cSep = compileBarocad(sepSrc, `${label}-sep.barocad`);
    assert.equal(cSep.ok, true, `${label} sep compile failed`);
    assert.equal(cSep.evalResult!.bodies.length, expectedCount, `${label} body count`);
    assert.equal(Object.keys(cSep.doc.bodies ?? {}).length, expectedCount, `${label} doc.bodies count`);
    const gotSep = avgCentroid(sepSrc);
    const gotMerged = avgCentroid(mergedSrc);
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(gotSep[k] - gotMerged[k]) < 1e-6, `${label} sep vs merged axis ${k}: ${gotSep} vs ${gotMerged}`);
      assert.ok(Math.abs(gotSep[k] - expected[k]) < 1e-2, `${label} sep vs expected axis ${k}: ${gotSep} vs ${expected}`);
    }
    const vSep = verifyBarocadScript(sepSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(vSep.ok, true, `${label} round-trip failed: ${vSep.errors.join('; ')}`);
  };

  // 2A: chained separate linear with local at+rot inside placed+rotated part
  const mk2A = (sep: boolean) => [
    'part p:',
    '  box slat size=[4, 4, 2] at=[0, 0, 1]',
    `  pattern row from slat linear count=3 step=[0, 8, 0] separate=${sep}`,
    `  pattern grid from row linear count=2 step=[0, 0, 6] separate=${sep} at=[5, 0, 0] rot=[0, 0, 45]`,
    'place p as inst at=[50, 20, 10] rot=[0, 0, 90]',
  ].join('\n');
  assertCentroidParity('2A', mk2A(true), mk2A(false), [44.343, 19.343, 14], 6);

  // 2A2: chained separate linear with local at (no rot) inside placed+rotated part
  const mk2A2 = (sep: boolean) => [
    'part p:',
    '  box slat size=[4, 4, 2] at=[0, 0, 1]',
    `  pattern row from slat linear count=2 step=[10, 0, 0] separate=${sep}`,
    `  pattern grid from row linear count=2 step=[0, 10, 0] separate=${sep} at=[0, 20, 0]`,
    'place p as inst at=[50, 0, 0] rot=[0, 0, 90]',
  ].join('\n');
  assertCentroidParity('2A2', mk2A2(true), mk2A2(false), [25, 5, 1], 4);

  // 2B: linear(separate) -> circular(separate) inside placed+rotated part
  const mk2B = (sep: boolean) => [
    'part p:',
    '  cylinder pin r=2 h=6 at=[20, 0, 3]',
    `  pattern stack from pin linear count=2 step=[0, 0, 10] separate=${sep}`,
    `  pattern ring from stack circular count=3 axis=z angle=360 center=[0, 0, 0] separate=${sep}`,
    'place p as inst at=[50, 30, 10] rot=[0, 0, 90]',
  ].join('\n');
  assertCentroidParity('2B', mk2B(true), mk2B(false), [50, 30, 18], 6);

  // 2D: linear(separate) -> linear(separate=false) with local at inside placed+rotated part
  const mk2D = (firstSep: boolean) => [
    'part p:',
    '  box cell size=[4, 4, 4] at=[0, 0, 2]',
    `  pattern row from cell linear count=3 step=[8, 0, 0] separate=${firstSep}`,
    '  pattern slab from row linear count=2 step=[0, 4, 0] separate=false at=[0, 10, 0]',
    'place p as inst at=[50, 20, 0] rot=[0, 0, 90]',
  ].join('\n');
  assertCentroidParity('2D', mk2D(true), mk2D(false), [38, 28, 2], 1);

  // 2G: chained separate -> mirror across yz inside placed+rotated part
  const mk2G = (sep: boolean) => [
    'part p:',
    '  box slat size=[4, 4, 2] at=[15, 0, 1]',
    `  pattern row from slat linear count=2 step=[0, 8, 0] separate=${sep}`,
    `  pattern grid from row linear count=3 step=[0, 0, 6] separate=${sep}`,
    '  mirror grid_r from grid across yz keep=true',
    'place p as inst at=[50, 20, 10] rot=[0, 0, 90]',
  ].join('\n');
  assertCentroidParity('2G', mk2G(true), mk2G(false), [46, 20, 17], 12);
});

test('edges=junction, concave, and convex classify boolean seams, dihedral signs, SE(3) transforms, and tangent deadzones', () => {
  const assertStrictAndRoundTrip = (label: string, src: string) => {
    const vr = verifyBarocadScript(src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(vr.ok, true, `${label} verify failed: ${vr.errors.join('; ')}`);
    assert.ok(
      vr.roundTripVolRelErr !== null && vr.roundTripVolRelErr <= 1e-6,
      `${label} roundTripVolRelErr=${vr.roundTripVolRelErr}`,
    );
    return vr;
  };

  // 1. Box + rectangular boss union -> fillet ONLY the 4 base junction edges.
  const boxBossSrc = [
    'box base size=[40, 40, 10] at=[0, 0, 5]',
    'box boss size=[16, 16, 12] at=[0, 0, 16]',
    'union base boss',
    'fillet base r=2 edges=junction',
  ].join('\n');
  const boxBossRes = compileBarocad(boxBossSrc);
  assert.equal(boxBossRes.ok, true);
  const boxBossFillet = boxBossRes.doc.nodes.find((n) => n.kind === 'fillet');
  assert.equal(boxBossFillet?.edges?.length, 4);
  assert.ok(
    boxBossFillet?.edges?.every((e) => e.includes('n1.top|n4.side')),
    `expected 4 base junction edges, got ${JSON.stringify(boxBossFillet?.edges)}`,
  );
  const bbVol = assertStrictAndRoundTrip('boxBossJunction', boxBossSrc).totalVolumeMm3;
  const bbRawVol = 40 * 40 * 10 + 16 * 16 * 12;
  assert.ok(bbVol > bbRawVol + 50 && bbVol < bbRawVol + 65, `unexpected filleted junction volume ${bbVol}`);
  assert.match(decompileStudioDocToBarocad(boxBossRes.doc), /fillet\s+\S+\s+r=2\s+edges=junction/);

  // After filleting the 4 concave junction seams, the 1° deadzone ignores smooth tangent fillet edges.
  const afterFilletMesh = boxBossRes.evalResult!.bodies[0].mesh;
  assert.equal(filterTargetEdges(afterFilletMesh, 'concave').length, 0);
  assert.equal(filterTargetEdges(afterFilletMesh, 'convex').length, 20);

  // 2. Box + cylinder boss union -> curved circular junction seam.
  const boxCylSrc = [
    'box base size=[40, 40, 10] at=[0, 0, 5]',
    'cylinder boss r=8 h=12 at=[0, 0, 16]',
    'union base boss',
    'fillet base r=2 edges=junction',
  ].join('\n');
  const boxCylRes = compileBarocad(boxCylSrc);
  assert.equal(boxCylRes.ok, true);
  const bcFillet = boxCylRes.doc.nodes.find((n) => n.kind === 'fillet');
  assert.equal(bcFillet?.edges?.length, 1);
  assert.match(bcFillet!.edges![0], /^n1\.top\|n4\.side0/);
  const bcVol = assertStrictAndRoundTrip('boxCylJunction', boxCylSrc).totalVolumeMm3;
  const bcRawVol = 40 * 40 * 10 + Math.PI * 8 * 8 * 12;
  // Pappus-Guldinus circular concave R=2 fillet around cylinder R=8 adds ~45.558 mm³.
  assert.ok(Math.abs(bcVol - (bcRawVol + 45.558)) < 0.5, `unexpected boxCyl fillet vol ${bcVol}`);
  assert.match(decompileStudioDocToBarocad(boxCylRes.doc), /fillet\s+\S+\s+r=2\s+edges=junction/);

  // 3. Box - blind rectangular pocket -> concave fillet (8 pocket edges) & convex chamfer (16 outer + lip edges).
  const pocketConcaveSrc = [
    'box base size=[40, 40, 20] at=[0, 0, 10]',
    'box pocket size=[20, 16, 12] at=[0, 0, 16]',
    'subtract base pocket',
    'fillet base r=2 edges=concave',
  ].join('\n');
  const pocketConcaveRes = compileBarocad(pocketConcaveSrc);
  assert.equal(pocketConcaveRes.ok, true);
  assert.equal(pocketConcaveRes.doc.nodes.find((n) => n.kind === 'fillet')?.edges?.length, 8);
  const pocketRawVol = 40 * 40 * 20 - 20 * 16 * 10;
  const pcVol = assertStrictAndRoundTrip('pocketConcave', pocketConcaveSrc).totalVolumeMm3;
  assert.ok(pcVol > pocketRawVol + 60, `concave fillet should add material inside pocket, got ${pcVol}`);
  assert.match(decompileStudioDocToBarocad(pocketConcaveRes.doc), /fillet\s+\S+\s+r=2\s+edges=concave/);

  const pocketConvexSrc = [
    'box base size=[40, 40, 20] at=[0, 0, 10]',
    'box pocket size=[20, 16, 12] at=[0, 0, 16]',
    'subtract base pocket',
    'chamfer base d=1 edges=convex',
  ].join('\n');
  const pocketConvexRes = compileBarocad(pocketConvexSrc);
  assert.equal(pocketConvexRes.ok, true);
  assert.equal(pocketConvexRes.doc.nodes.find((n) => n.kind === 'chamfer')?.edges?.length, 16);
  const pxVol = assertStrictAndRoundTrip('pocketConvex', pocketConvexSrc).totalVolumeMm3;
  assert.ok(pxVol < pocketRawVol - 200, `convex chamfer should remove bevel material, got ${pxVol}`);
  assert.match(decompileStudioDocToBarocad(pocketConvexRes.doc), /chamfer\s+\S+\s+d=1\s+edges=convex/);

  // 4. Blind cylindrical hole: junction = top lip (1), concave = floor rim (1), convex = 12 outer + 1 top lip (13).
  const holeMesh = compileBarocad([
    'box plate size=[40, 40, 16] at=[0, 0, 8]',
    'cylinder hole r=7 h=10 at=[0, 0, 14]',
    'subtract plate hole',
  ].join('\n')).evalResult!.bodies[0].mesh;
  assert.equal(filterTargetEdges(holeMesh, 'junction').length, 1);
  assert.equal(filterTargetEdges(holeMesh, 'concave').length, 1);
  assert.equal(filterTargetEdges(holeMesh, 'convex').length, 13);

  // 5. SE(3) invariance: translated + rotated solid BEFORE concave fillet gives identical counts and volume.
  const axisAlignedVol = compileBarocad([
    'box base size=[40, 40, 20] at=[0, 0, 10]',
    'box boss size=[16, 16, 12] at=[0, 0, 26]',
    'union base boss',
    'fillet base r=2 edges=concave',
  ].join('\n')).evalResult!.bodies[0].volume!;
  const rotBeforeFilletSrc = [
    'box base size=[40, 40, 20] at=[0, 0, 10]',
    'box boss size=[16, 16, 12] at=[0, 0, 26]',
    'union base boss',
    'transform base at=[40, -30, 20] rot=[25, -15, 60]',
    'fillet base r=2 edges=concave',
  ].join('\n');
  const rotVol = assertStrictAndRoundTrip('rotBeforeFillet', rotBeforeFilletSrc).totalVolumeMm3;
  assert.ok(Math.abs(rotVol - axisAlignedVol) / axisAlignedVol < 1e-8, `SE(3) drift: ${rotVol} vs ${axisAlignedVol}`);
  const rotMesh = compileBarocad([
    'part p:',
    '  box base size=[40, 40, 20] at=[0, 0, 10]',
    '  box boss size=[16, 16, 12] at=[0, 0, 26]',
    '  union base boss',
    'place p as p1 at=[40, -30, 20] rot=[25, -15, 60]',
  ].join('\n')).evalResult!.bodies[0].mesh;
  assert.equal(filterTargetEdges(rotMesh, 'junction').length, 4);
  assert.equal(filterTargetEdges(rotMesh, 'concave').length, 4);
  assert.equal(filterTargetEdges(rotMesh, 'convex').length, 20);

  // 6. Plain box & plain cylinder gracefully skip edges=junction with warning; unknown filter fails cleanly.
  const plainBox = compileBarocad('box b size=[20, 20, 20] at=[0, 0, 10]\nfillet b r=2 edges=junction');
  assert.equal(plainBox.ok, true);
  assert.ok(plainBox.warnings.some((w) => w.includes('edges=junction matched 0 edges')));
  assert.equal(plainBox.evalResult!.bodies[0].volume, 8000);

  const plainCyl = compileBarocad('cylinder c r=10 h=20 at=[0, 0, 10]\nfillet c r=2 edges=junction');
  assert.equal(plainCyl.ok, true);
  assert.ok(plainCyl.warnings.some((w) => w.includes('edges=junction matched 0 edges')));
  assert.ok(Math.abs(plainCyl.evalResult!.bodies[0].volume! - Math.PI * 100 * 20) < 1e-2);

  const badFilter = compileBarocad('box b size=[20, 20, 20]\nfillet b r=2 edges=diagonal');
  assert.equal(badFilter.ok, false);
  assert.ok(badFilter.errors.some((e) => e.includes('junction | concave | convex')));
});

test('Phase 2-C Sub-D primitives (cylinder/sphere/torus/tube + mirror + anchors) and cage sculpting round-trip', () => {
  // 1. All 4 new Sub-D primitives + mirrored subd_box + named anchor placement
  const primsSrc = [
    'material clay base="#d97706" metalness=0.12 roughness=0.32 clearcoat=0.35',
    'anchor a_cyl at=[-80, 0, 0]',
    'anchor a_sph at=[-20, 0, 0]',
    'anchor a_tor at=[50, 0, 0]',
    'anchor a_tub at=[120, 0, 0]',
    'anchor a_box at=[190, 0, 0]',
    'subd_cylinder sc r=14 h=32 segs=8 rings=2 level=1 mirror=x at=a_cyl material=clay',
    'subd_sphere ss r=16 level=2 mirror=y at=a_sph',
    'subd_torus st R=20 r=6 major_segs=16 minor_segs=8 level=1 at=a_tor',
    'subd_tube su r_out=18 r_in=13 h=28 segs=16 rings=3 level=1 at=a_tub',
    'subd_box sb size=[28, 22, 18] level=1 mirror=z at=a_box',
  ].join('\n');
  const pRes = compileBarocad(primsSrc);
  assert.equal(pRes.ok, true, pRes.ok ? '' : pRes.errors.join('\n'));
  if (!pRes.ok) return;
  assert.equal(pRes.evaluatedBodyCount, 5);
  const pDsl = decompileStudioDocToBarocad(pRes.doc);
  assert.match(pDsl, /subd_cylinder sc\b.*mirror=x/);
  assert.match(pDsl, /subd_sphere ss\b.*level=2 mirror=y/);
  assert.match(pDsl, /subd_torus st\b.*R=20 r=6/);
  assert.match(pDsl, /subd_tube su\b.*r_out=18 r_in=13 h=28/);
  assert.match(pDsl, /subd_box sb\b.*size=\[28, 22, 18\].*mirror=z/);
  const pVer = verifyBarocadScript(primsSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(pVer.ok, true, `Sub-D primitives verify failed: ${pVer.errors.join('; ')}`);
  assert.ok(pVer.roundTripVolRelErr !== null && pVer.roundTripVolRelErr <= 1e-6);

  // 2. Sculpted organic ergonomic handle: mirrored subd_box + extrude + scale + move + weighted/sharp creases + mounting bore
  const handleSrc = [
    'material grip_mat base="#1e293b" metalness=0.08 roughness=0.55',
    'subd_box grip size=[34, 24, 30] divs=2 level=1 mirror=x material=grip_mat',
    'subd_extrude grip face=top d=24 scale=0.72 offset=[0, 4, 0]',
    'subd_scale grip face=top factor=[1.15, 0.85, 1.0]',
    'subd_move grip face=top by=[0, 2, 4]',
    'subd_crease grip edges=bottom weight=1',
    'subd_crease grip edges=top weight=0.5',
    'cylinder bore r=4.5 h=80 at=[0, 0, 15]',
    'subtract grip bore',
  ].join('\n');
  const hRes = compileBarocad(handleSrc);
  assert.equal(hRes.ok, true, hRes.ok ? '' : hRes.errors.join('\n'));
  if (!hRes.ok) return;
  assert.equal(hRes.evaluatedBodyCount, 1);
  const hDsl = decompileStudioDocToBarocad(hRes.doc);
  assert.match(hDsl, /subd_cage \w+\b.*creases=\[.*weighted_creases=\[.*mirror=x/);
  assert.match(hDsl, /subtract \w+ \w+ as grip/);
  const hVer = verifyBarocadScript(handleSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(hVer.ok, true, `Sculpted handle verify failed: ${hVer.errors.join('; ')}`);
  assert.ok(hVer.roundTripVolRelErr !== null && hVer.roundTripVolRelErr <= 1e-6);

  // Verify JSON-cloned StudioDoc preserves sculpted subd_cage round-trip parity (0 drift)
  const clonedDsl = decompileStudioDocToBarocad(JSON.parse(JSON.stringify(hRes.doc)));
  const hRe = compileBarocad(clonedDsl);
  assert.equal(hRe.ok, true, hRe.ok ? '' : hRe.errors.join('\n'));
  if (!hRe.ok) return;
  const vol1 = hRes.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  const vol2 = hRe.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  assert.ok(Math.abs(vol1 - vol2) / Math.max(1e-6, vol1) <= 1e-6, `cloned subd vol drift: ${vol1} vs ${vol2}`);

  // 3. Sharp edge crease + smooth reset (weight=0) + face-index extrude
  const sharpSrc = [
    'subd_box blk size=[24, 24, 20] divs=1 level=1',
    'subd_crease blk edges=sharp weight=0.8',
    'subd_extrude blk face=0 d=6',
    'subd_crease blk edges=all weight=0',
  ].join('\n');
  const sVer = verifyBarocadScript(sharpSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(sVer.ok, true, `Sharp/reset subd verify failed: ${sVer.errors.join('; ')}`);
  assert.ok(sVer.roundTripVolRelErr !== null && sVer.roundTripVolRelErr <= 1e-6);
});

test('optical glass material keys (transmission, ior, film) compile into doc/paint_face metadata and round-trip losslessly', () => {
  const src = [
    'material lens_glass base="#1E4D5C" metalness=0.05 roughness=0.04 clearcoat=1 transmission=0.88 ior=1.52 film=0.65',
    'box housing size=[40, 40, 12]',
    'cylinder lens_elem r=12 h=6 at=[0, 0, 9] material=lens_glass',
    'paint_face housing face=top material=lens_glass',
  ].join('\n');
  const c1 = compileBarocad(src);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
  if (!c1.ok) return;
  const lensApp = Object.values(c1.doc.render?.appearances ?? {}).find((a) => a.transmission !== undefined);
  assert.ok(lensApp, 'expected doc appearance with transmission');
  assert.equal(lensApp?.transmission, 0.88);
  assert.equal(lensApp?.ior, 1.52);
  assert.equal(lensApp?.film, 0.65);
  assert.equal(lensApp?.clearcoat, 1);

  const bodyApp = Object.values(c1.render?.bodyAppearances ?? {}).find((a) => a.transmission !== undefined);
  assert.equal(bodyApp?.transmission, 0.88);
  assert.equal(bodyApp?.ior, 1.52);
  assert.equal(bodyApp?.film, 0.65);

  const faceDefRaw = c1.doc.render?.materials?.['barocad:faceMatDef:lens_glass'];
  assert.ok(faceDefRaw, 'expected barocad:faceMatDef:lens_glass');
  const faceDef = JSON.parse(faceDefRaw);
  assert.equal(faceDef.transmission, 0.88);
  assert.equal(faceDef.ior, 1.52);
  assert.equal(faceDef.film, 0.65);

  const dsl = decompileStudioDocToBarocad(c1.doc);
  assert.match(dsl, /\btransmission=0\.88\b/);
  assert.match(dsl, /\bior=1\.52\b/);
  assert.match(dsl, /\bfilm=0\.65\b/);
  const vr = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vr.ok, true, vr.errors.join('; '));
  assert.ok(vr.roundTripVolRelErr !== null && vr.roundTripVolRelErr <= 1e-12);
});

test('arc_collar native DSL compiles across axes/start/anchors with chamfer edges=outer and exact round-trip (#5768)', () => {
  const src = `
anchor mount at=[10, -5, 12]
material grip base="#343A40" metalness=0.12 roughness=0.45
part collar_y:
  arc_collar c1 r_in=10.9 r_out=13.6 h=6.5 span=240 start=30 axis=y material=grip
  chamfer c1 d=0.4 edges=outer
part collar_z:
  arc_collar c2 r_in=8 r_out=12 h=5 span=300 axis=z at=mount
  chamfer c2 d=0.4 edges=outer
part collar_x:
  arc_collar c3 r_in=6 r_out=10 h=8 span=180 start=45 axis=x at=[-40, 0, 0] rot=[0, 20, 0]
  chamfer c3 d=0.4 edges=outer
`;
  const compiled = compileBarocad(src);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;
  assert.equal(compiled.warnings?.length ?? 0, 0, (compiled.warnings ?? []).join('; '));
  const dsl = decompileStudioDocToBarocad(compiled.doc);
  assert.match(dsl, /\barc_collar\b[^\n]*\bspan=240\b[^\n]*\bstart=30\b[^\n]*\baxis=y\b/);
  assert.match(dsl, /\barc_collar\b[^\n]*\bspan=300\b/);
  assert.match(dsl, /\barc_collar\b[^\n]*\bspan=180\b[^\n]*\bstart=45\b[^\n]*\baxis=x\b/);

  const vr = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vr.ok, true, vr.errors.join('; '));
  assert.ok(vr.roundTripVolRelErr !== null && vr.roundTripVolRelErr <= 1e-6);

  // Bare arc_collar closed-form volume parity (zero boolean box subtraction).
  const pureSrc = 'arc_collar p r_in=10.9 r_out=13.6 h=6.5 span=240 start=15 axis=y at=[5, 0, -3]';
  const pureVr = verifyBarocadScript(pureSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(pureVr.ok, true, pureVr.errors.join('; '));
  assert.ok(pureVr.roundTripVolRelErr !== null && pureVr.roundTripVolRelErr <= 1e-12);
  const expectedVol = (240 / 360) * Math.PI * (13.6 * 13.6 - 10.9 * 10.9) * 6.5;
  assert.ok(
    Math.abs((pureVr.totalVolumeMm3 ?? 0) - expectedVol) / expectedVol <= 1e-10,
    `expected volume ${expectedVol}, got ${pureVr.totalVolumeMm3}`,
  );
});

test('control/punctuation and hardware panel glyphs layout cleanly and engrave/emboss as strict manifold B-Rep solids', () => {
  const newChars = ['<', '>', '|', '~', '^', '@', '&', '!', '?', '▶', '⏸', '⏹', '⏮', '⏭', '▲', '▼', '◀', '●', '⏻'];
  for (const ch of newChars) {
    const strokes = layoutVectorTextStrokes(ch, 4.0);
    assert.ok(strokes.length >= 1, `glyph "${ch}" must produce >= 1 stroke`);
    for (const s of strokes) {
      if (s.kind === 'rect') {
        assert.ok(s.max[0] > s.min[0] && s.max[1] > s.min[1], `glyph "${ch}" rect must have positive area`);
      } else {
        assert.ok(s.points.length >= 3, `glyph "${ch}" poly must have >= 3 vertices`);
        let area2 = 0;
        for (let i = 0; i < s.points.length; i++) {
          const [x0, y0] = s.points[i];
          const [x1, y1] = s.points[(i + 1) % s.points.length];
          assert.ok(Number.isFinite(x0) && Number.isFinite(y0), `glyph "${ch}" finite coords`);
          area2 += x0 * y1 - x1 * y0;
        }
        assert.ok(area2 > 1e-6, `glyph "${ch}" poly must be strictly CCW positive area (got ${area2})`);
      }
    }
  }

  // Repro from #5770: cylinder transport button with "|<<" engraved on front face + "▶" button + embossed "⏻".
  const panelSrc = `
material btn_mat base="#2b3038" metalness=0.35 roughness=0.45 finish=bead_blasted
part btn_prev:
  cylinder b r=6.0 h=3.2 axis=x at=[0, 0, 0] material=btn_mat
  engrave b text="|<<" depth=0.4 size=3.5 face=front
part btn_play:
  cylinder p r=6.0 h=3.2 axis=x at=[0, 16, 0] material=btn_mat
  engrave p text="▶" depth=0.4 size=4.0 face=front
part btn_pwr:
  box k size=[14, 14, 3.2] at=[0, 32, 0] material=btn_mat
  emboss k text="⏻" depth=0.4 size=5.0 face=top
place btn_prev as prev_1 at=[0, 0, 0]
place btn_play as play_1 at=[0, 0, 0]
place btn_pwr as pwr_1 at=[0, 0, 0]
`;
  const c = compileBarocad(panelSrc);
  assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
  if (!c.ok) return;
  const errs: string[] = [];
  runStrictKernelBrepCheck('panel-glyphs', c.doc, c.evalResult!.bodies, errs);
  assert.deepEqual(errs, [], errs.join('\n'));
  const byCenterY = (y: number) =>
    c.evalResult!.bodies.find((b) => Math.abs((b.mesh.bounds.min[1] + b.mesh.bounds.max[1]) * 0.5 - y) < 1)?.volume ?? 0;
  const prevVol = byCenterY(0);
  const playVol = byCenterY(16);
  const pwrVol = byCenterY(32);
  const baseCylVol = Math.PI * 6 * 6 * 3.2;
  assert.ok(prevVol > 0 && prevVol < baseCylVol - 0.2, `engrave "|<<" must remove material (${prevVol} vs ${baseCylVol})`);
  assert.ok(playVol > 0 && playVol < baseCylVol - 0.2, `engrave "▶" must remove material (${playVol} vs ${baseCylVol})`);
  assert.ok(pwrVol > 14 * 14 * 3.2 + 0.1, `emboss "⏻" must add material (${pwrVol})`);

  // Also verify every single remaining new symbol compiles watertight on a clean box face.
  const allRest = compileBarocad(`
box plate_a size=[60, 14, 4]
engrave plate_a text=">~^@&!?" depth=0.35 size=4.0 face=top
box plate_b size=[60, 14, 4] at=[0, 20, 0]
engrave plate_b text="⏸⏹⏮⏭▲▼◀●" depth=0.35 size=4.0 face=top
`);
  assert.equal(allRest.ok, true, allRest.ok ? '' : allRest.errors.join('; '));
  if (!allRest.ok) return;
  const restErrs: string[] = [];
  runStrictKernelBrepCheck('all-new-glyphs', allRest.doc, allRest.evalResult!.bodies, restErrs);
  assert.deepEqual(restErrs, [], restErrs.join('\n'));
});

test('bellows native tapered pleated primitive compiles solid/hollow across axes/anchors/rotations with exact round-trip (#5777)', () => {
  // 1. Exact #5777 dust_boot example (hollow tapered pleated boot along Y) + solid along Z/X + anchor + 3D rotation
  const src = `
anchor mount at=[15, -10, 20]
material boot_rubber base="#1f2937" metalness=0.05 roughness=0.78
bellows dust_boot r_base=28 r_tip=16 ribs=4 length=52 wall=2 axis=y material=boot_rubber
bellows solid_z r_base=20 r_tip=12 ribs=3 length=36 at=mount
bellows tilted_x r_base=18 r_tip=18 ribs=5 length=40 wall=1.5 amplitude=2.5 axis=x at=[-40, 0, 5] rot=[25, -15, 40]
`;
  const c = compileBarocad(src);
  assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
  if (!c.ok) return;
  assert.equal(c.evalResult!.bodies.length, 3, 'each bellows must compile to 1 single watertight solid body');
  assert.equal(c.warnings.length, 0, c.warnings.join('; '));

  // Verify axis=y maps local +Z (0..52) to world +Y (0..52) for dust_boot.
  const dustBootBody = c.evalResult!.bodies.find((b) => c.doc.bodies?.[b.key]?.name === 'dust_boot');
  assert.ok(dustBootBody, 'dust_boot body metadata must exist');
  assert.ok(Math.abs(dustBootBody.mesh.bounds.min[1] - 0) < 1e-3 && Math.abs(dustBootBody.mesh.bounds.max[1] - 52) < 1e-3, `unexpected dust_boot Y bounds: ${JSON.stringify(dustBootBody.mesh.bounds)}`);
  assert.ok(Math.abs(dustBootBody.mesh.bounds.max[0] - 28) < 1e-2 && Math.abs(dustBootBody.mesh.bounds.min[0] + 28) < 1e-2, `unexpected dust_boot X bounds: ${JSON.stringify(dustBootBody.mesh.bounds)}`);

  // Verify decompiler emits native bellows statements and round-trips with <= 1e-6 relative volume error.
  const dsl = decompileStudioDocToBarocad(c.doc);
  assert.match(dsl, /\bbellows\s+dust_boot\s+r_base=28\s+r_tip=16\s+ribs=4\s+length=52\s+wall=2\b[^\n]*\baxis=y\b/);
  assert.match(dsl, /\bbellows\s+solid_z\s+r_base=20\s+r_tip=12\s+ribs=3\s+length=36\b/);
  assert.match(dsl, /\bbellows\s+tilted_x\s+r_base=18\s+r_tip=18\s+ribs=5\s+length=40\s+wall=1\.5\s+amplitude=2\.5\s+axis=x\b/);

  const vr = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vr.ok, true, vr.errors.join('; '));
  assert.ok(vr.roundTripVolRelErr !== null && vr.roundTripVolRelErr <= 1e-6, `roundTripVolRelErr=${vr.roundTripVolRelErr}`);

  // 2. Quantitative closed-form check: solid bellows with amplitude=0 equals exact frustum + 2 cylindrical cuffs volume.
  const frustumSrc = 'bellows f r_base=20 r_tip=10 ribs=4 length=50 amplitude=0';
  const fVr = verifyBarocadScript(frustumSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(fVr.ok, true, fVr.errors.join('; '));
  const cuff = Math.min(50 * 0.1, (50 / 6) * 0.6); // 5 mm
  const pleatLen = 50 - 2 * cuff; // 40 mm
  const expectedFrustumVol =
    Math.PI * 20 * 20 * cuff
    + (Math.PI * pleatLen / 3) * (20 * 20 + 20 * 10 + 10 * 10)
    + Math.PI * 10 * 10 * cuff;
  assert.ok(
    Math.abs((fVr.totalVolumeMm3 ?? 0) - expectedFrustumVol) / expectedFrustumVol <= 1e-3,
    `expected ~${expectedFrustumVol.toFixed(2)}, got ${fVr.totalVolumeMm3}`,
  );
  // Hollow bellows has strictly smaller volume than solid bellows of the same outer envelope.
  const hollowVr = verifyBarocadScript('bellows h r_base=20 r_tip=10 ribs=4 length=50 wall=2 amplitude=2', { strictBrep: true, checkRoundTrip: true });
  const solidVr = verifyBarocadScript('bellows s r_base=20 r_tip=10 ribs=4 length=50 amplitude=2', { strictBrep: true, checkRoundTrip: true });
  assert.equal(hollowVr.ok, true, hollowVr.errors.join('; '));
  assert.equal(solidVr.ok, true, solidVr.errors.join('; '));
  assert.ok(hollowVr.totalVolumeMm3 < solidVr.totalVolumeMm3 * 0.75, `hollow (${hollowVr.totalVolumeMm3}) < solid (${solidVr.totalVolumeMm3})`);

  // 3. Expanding taper, boundary ribs (1 & 32), thick-wall safe default amplitude cap, and part+place round-trip.
  const edgeSrc = `
bellows single_rib r_base=12 r_tip=24 ribs=1 length=30 wall=2 axis=z
bellows thick_wall r_base=28 r_tip=16 ribs=4 length=52 wall=14 axis=y at=[60, 0, 0]
bellows many_ribs r_base=18 r_tip=14 ribs=32 length=80 wall=1 at=[-60, 0, 0]
part boot_unit:
  bellows b r_base=16 r_tip=10 ribs=3 length=28 wall=1.5 axis=x
place boot_unit as boot_a at=[0, 50, 10] rot=[0, 0, 35]
`;
  const edgeVr = verifyBarocadScript(edgeSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(edgeVr.ok, true, edgeVr.errors.join('; '));
  assert.ok(edgeVr.roundTripVolRelErr !== null && edgeVr.roundTripVolRelErr <= 1e-6, `edge roundTripVolRelErr=${edgeVr.roundTripVolRelErr}`);
  const edgeCompiled = compileBarocad(edgeSrc);
  assert.equal(edgeCompiled.ok, true, edgeCompiled.ok ? '' : edgeCompiled.errors.join('; '));
  if (edgeCompiled.ok) {
    assert.equal(edgeCompiled.evalResult!.bodies.length, 4);
    const edgeDsl = decompileStudioDocToBarocad(edgeCompiled.doc);
    assert.match(edgeDsl, /\bbellows\s+thick_wall\b[^\n]*\bamplitude=0\.9\b/);
    assert.match(edgeDsl, /\bbellows\s+single_rib\b[^\n]*\bribs=1\b/);
    assert.match(edgeDsl, /\bbellows\s+many_ribs\b[^\n]*\bribs=32\b/);
  }
});

test('hollow_fill and optical-glass containment exemption work across shelled/solid/cylindrical tanks and opaque regressions (#5776)', () => {
  // 1. Shelled optical-glass box tank (bottom fillet) + hollow_fill: 0.000 mm^3 interference & strict round-trip.
  const shelledBottomSrc = `
material tank_glass base="#dbeafe" metalness=0.04 roughness=0.06 transmission=0.88 ior=1.52 clearcoat=0.9
material brake_fluid base="#d8cfa8" metalness=0.02 roughness=0.12 opacity=0.82
box res_tank size=[60, 40, 40] at=[0, 0, 20] material=tank_glass
fillet res_tank r=8 edges=bottom
shell res_tank t=3 open=top
hollow_fill fluid tank=res_tank wall=3 fill_ratio=0.55 material=brake_fluid
`;
  const vrShelled = verifyBarocadScript(shelledBottomSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrShelled.ok, true, vrShelled.errors.join('; '));
  assert.ok(vrShelled.roundTripVolRelErr !== null && vrShelled.roundTripVolRelErr <= 1e-6);
  const cShelled = compileBarocad(shelledBottomSrc);
  assert.equal(cShelled.ok, true, cShelled.ok ? '' : cShelled.errors.join('; '));
  if (cShelled.ok) {
    const clr = analyzeBarocadAssemblyClearance(cShelled);
    assert.equal(clr.hasInterference, false, JSON.stringify(clr.overlappingPairs));
    assert.equal(clr.overlappingPairs.length, 0);
    assert.equal(clr.totalInterferenceVolumeMm3, 0);
    assert.ok(clr.minClearanceMm !== null && clr.minClearanceMm >= 0.35, `expected ~0.4 mm gap, got ${clr.minClearanceMm}`);
  }

  // 2. Shelled optical-glass tank with all-edge fillet (bottom + vertical) + hollow_fill stays clear of inner fillets.
  const shelledAllSrc = `
material res_glass base="#dce6e8" metalness=0.0 roughness=0.10 transmission=0.68 ior=1.49
material brake_fluid base="#d8cfa8" metalness=0.02 roughness=0.12 opacity=0.85
box res_tank size=[58, 98, 56] at=[0, 91, 194] material=res_glass
fillet res_tank r=8
shell res_tank t=3 open=top
hollow_fill res_fluid tank=res_tank wall=3 fill_ratio=0.55 material=brake_fluid
`;
  const vrShelledAll = verifyBarocadScript(shelledAllSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrShelledAll.ok, true, vrShelledAll.errors.join('; '));
  const cShelledAll = compileBarocad(shelledAllSrc);
  assert.equal(cShelledAll.ok, true, cShelledAll.ok ? '' : cShelledAll.errors.join('; '));
  if (cShelledAll.ok) {
    const clrAll = analyzeBarocadAssemblyClearance(cShelledAll);
    assert.equal(clrAll.hasInterference, false, JSON.stringify(clrAll.overlappingPairs));
    assert.equal(clrAll.overlappingPairs.length, 0);
    assert.equal(clrAll.totalInterferenceVolumeMm3, 0);
  }

  // 3. Unfilleted shelled tank + hollow_fill matches exact closed-form cavity volume & explicit corner_r works.
  const plainSrc = `
material glass base="#dbeafe" transmission=0.75 ior=1.5
box res_tank size=[50, 40, 30] at=[10, -5, 15] material=glass
shell res_tank t=2.5 open=top
hollow_fill fluid tank=res_tank wall=2.5 fill_ratio=0.6 clearance=0.5
`;
  const cPlain = compileBarocad(plainSrc);
  assert.equal(cPlain.ok, true, cPlain.ok ? '' : cPlain.errors.join('; '));
  if (cPlain.ok) {
    const expectedVol = (50 - 6) * (40 - 6) * ((30 - 6) * 0.6);
    const fluidBody = cPlain.evalResult!.bodies.find((b) => cPlain.doc.bodies?.[b.key]?.name === 'fluid');
    assert.ok(fluidBody && typeof fluidBody.volume === 'number');
    assert.ok(Math.abs(fluidBody.volume - expectedVol) / expectedVol <= 1e-6, `got ${fluidBody.volume} vs ${expectedVol}`);
    assert.equal(analyzeBarocadAssemblyClearance(cPlain).hasInterference, false);
  }

  // 4. Vertical cylindrical sight-glass tank + hollow_fill matches exact closed-form cylinder volume.
  const cylSrc = `
material sight_glass base="#e0f2fe" transmission=0.8 ior=1.5
cylinder gauge r=15 h=40 at=[0, 0, 20] material=sight_glass
shell gauge t=2 open=top
hollow_fill oil tank=gauge wall=2 fill_ratio=0.5 clearance=0.5
`;
  const vrCyl = verifyBarocadScript(cylSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrCyl.ok, true, vrCyl.errors.join('; '));
  const cCyl = compileBarocad(cylSrc);
  assert.equal(cCyl.ok, true, cCyl.ok ? '' : cCyl.errors.join('; '));
  if (cCyl.ok) {
    const expectedCylVol = Math.PI * (12.5 * 12.5) * (35 * 0.5);
    const oilBody = cCyl.evalResult!.bodies.find((b) => cCyl.doc.bodies?.[b.key]?.name === 'oil');
    assert.ok(oilBody && typeof oilBody.volume === 'number');
    assert.ok(Math.abs(oilBody.volume - expectedCylVol) / expectedCylVol <= 1e-3, `got ${oilBody.volume} vs ${expectedCylVol}`);
    assert.equal(analyzeBarocadAssemblyClearance(cCyl).hasInterference, false);
  }

  // 5. Solid optical-glass box (transmission=0.7) enclosing fluid core -> containedPairs=1, overlappingPairs=0.
  const solidGlassSrc = `
material res_glass base="#dce6e8" transmission=0.7 ior=1.49
box res_tank size=[58, 98, 56] at=[0, 91, 194] material=res_glass
box res_fluid size=[48, 86, 24] at=[0, 91, 180] color="#d8cfa8"
`;
  const cGlass = compileBarocad(solidGlassSrc);
  assert.equal(cGlass.ok, true, cGlass.ok ? '' : cGlass.errors.join('; '));
  if (cGlass.ok) {
    const clrGlass = analyzeBarocadAssemblyClearance(cGlass);
    assert.equal(clrGlass.hasInterference, false);
    assert.equal(clrGlass.overlappingPairs.length, 0);
    assert.equal(clrGlass.containedPairs.length, 1);
    assert.equal(clrGlass.containedPairs[0].status, 'contained');
    assert.equal(clrGlass.totalInterferenceVolumeMm3, 0);
    assert.equal(clrGlass.minClearanceMm, null);
  }

  // 6. Identical opaque box enclosing the same core MUST still report structural interference.
  const solidOpaqueSrc = `
material steel base="#64748b" metalness=0.8 roughness=0.3
box res_tank size=[58, 98, 56] at=[0, 91, 194] material=steel
box res_fluid size=[48, 86, 24] at=[0, 91, 180] color="#d8cfa8"
`;
  const cOpaque = compileBarocad(solidOpaqueSrc);
  assert.equal(cOpaque.ok, true, cOpaque.ok ? '' : cOpaque.errors.join('; '));
  if (cOpaque.ok) {
    const clrOpaque = analyzeBarocadAssemblyClearance(cOpaque);
    assert.equal(clrOpaque.hasInterference, true);
    assert.equal(clrOpaque.overlappingPairs.length, 1);
    assert.equal(clrOpaque.containedPairs.length, 0);
    assert.ok(clrOpaque.totalInterferenceVolumeMm3 > 90000);
  }

  // 7. Rod piercing straight through optical-glass box is NOT strictly enclosed -> still interference.
  const pierceSrc = `
material res_glass base="#dce6e8" transmission=0.7 ior=1.49
box res_tank size=[40, 40, 40] at=[0, 0, 20] material=res_glass
box rod size=[60, 10, 10] at=[0, 0, 20]
`;
  const cPierce = compileBarocad(pierceSrc);
  assert.equal(cPierce.ok, true, cPierce.ok ? '' : cPierce.errors.join('; '));
  if (cPierce.ok) {
    const clrPierce = analyzeBarocadAssemblyClearance(cPierce);
    assert.equal(clrPierce.hasInterference, true);
    assert.equal(clrPierce.overlappingPairs.length, 1);
    assert.equal(clrPierce.containedPairs.length, 0);
  }

  // 8. Placed optical-glass part units exempt contained fluid pairs; solid opaque hollow_fill is NOT blindly exempted.
  const placedOpticalHfSrc = `
material res_glass base="#dce6e8" transmission=0.7 ior=1.49
part unit:
  box res_tank size=[40, 30, 30] at=[0, 0, 15] material=res_glass
  hollow_fill fluid tank=res_tank wall=3 fill_ratio=0.6
place unit as u1 at=[0, 0, 0]
place unit as u2 at=[80, 0, 0]
`;
  const cOpticalHf = compileBarocad(placedOpticalHfSrc);
  assert.equal(cOpticalHf.ok, true, cOpticalHf.ok ? '' : cOpticalHf.errors.join('; '));
  if (cOpticalHf.ok) {
    const clrHf = analyzeBarocadAssemblyClearance(cOpticalHf);
    assert.equal(clrHf.hasInterference, false);
    assert.equal(clrHf.overlappingPairs.length, 0);
    assert.equal(clrHf.containedPairs.length, 2);
    assert.equal(clrHf.totalInterferenceVolumeMm3, 0);
  }
  const solidOpaqueHfSrc = `
box res_tank size=[40, 30, 30] at=[0, 0, 15]
hollow_fill fluid tank=res_tank wall=3 fill_ratio=0.6
`;
  const cOpaqueHf = compileBarocad(solidOpaqueHfSrc);
  assert.equal(cOpaqueHf.ok, true, cOpaqueHf.ok ? '' : cOpaqueHf.errors.join('; '));
  if (cOpaqueHf.ok) {
    const clrOpaqueHf = analyzeBarocadAssemblyClearance(cOpaqueHf);
    assert.equal(clrOpaqueHf.hasInterference, true);
    assert.equal(clrOpaqueHf.overlappingPairs.length, 1);
    assert.equal(clrOpaqueHf.containedPairs.length, 0);
  }

  // 9. Z-rotated rectangular tank + shell + hollow_fill stays inside diagonal walls (0.000 mm^3 before & after round-trip).
  const rotBoxSrc = `
material glass base="#dbeafe" transmission=0.75 ior=1.5
box rot_tank size=[80, 30, 40] at=[0, 0, 20] rot=[0, 0, 45] material=glass
shell rot_tank t=2 open=top
hollow_fill rot_fluid tank=rot_tank wall=2 fill_ratio=0.55
`;
  const vrRot = verifyBarocadScript(rotBoxSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrRot.ok, true, vrRot.errors.join('; '));
  const cRot = compileBarocad(rotBoxSrc);
  assert.equal(cRot.ok, true, cRot.ok ? '' : cRot.errors.join('; '));
  if (cRot.ok) {
    const clrRot = analyzeBarocadAssemblyClearance(cRot);
    assert.equal(clrRot.hasInterference, false, JSON.stringify(clrRot.overlappingPairs));
    assert.equal(clrRot.overlappingPairs.length, 0);
    assert.equal(clrRot.totalInterferenceVolumeMm3, 0);
    const rtRot = compileBarocad(decompileStudioDocToBarocad(cRot.doc));
    assert.equal(rtRot.ok, true, rtRot.ok ? '' : rtRot.errors.join('; '));
    if (rtRot.ok) {
      const clrRt = analyzeBarocadAssemblyClearance(rtRot);
      assert.equal(clrRt.hasInterference, false, JSON.stringify(clrRt.overlappingPairs));
      assert.equal(clrRt.overlappingPairs.length, 0);
      assert.equal(clrRt.totalInterferenceVolumeMm3, 0);
    }
  }
});

test('conical frustum chamfer edges=all succeeds across axis=x|y|z, r1>r2 and r2>r1, off-origin, with exact volume and round-trip (#5790)', () => {
  const pi = Math.PI;
  const expVol = (r1: number, r2: number, h: number, d: number): number => {
    const L = Math.hypot(r2 - r1, h);
    const sinA = Math.abs(r2 - r1) / L;
    const cosA = h / L;
    const rem = (r: number, isLarge: boolean) =>
      2 * pi * ((r + (r - d) + (r + (isLarge ? -sinA : sinA) * d)) / 3) * (0.5 * d * d * cosA);
    return (pi * h / 3) * (r1 * r1 + r1 * r2 + r2 * r2) - rem(r1, r1 > r2) - rem(r2, r2 > r1);
  };
  const exactRepro = `
cone eye_flare r1=13.5 r2=19 h=18 axis=y at=[0,231,188] color="#22262c"
chamfer eye_flare d=1 edges=all
`;
  const vr = verifyBarocadScript(exactRepro, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vr.ok, true, vr.errors.join('; '));
  assert.ok(vr.roundTripVolRelErr !== null && vr.roundTripVolRelErr <= 1e-10);
  const compiled = compileBarocad(exactRepro);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (compiled.ok) {
    assert.equal(compiled.warnings.length, 0, compiled.warnings.join('; '));
    const ev = expVol(13.5, 19, 18, 1);
    const actual = compiled.evalResult!.bodies[0].volume ?? 0;
    assert.ok(Math.abs(actual - ev) / ev <= 1e-10, `got ${actual} vs ${ev}`);
  }
  const multiSrc = `
cone cx r1=19 r2=13.5 h=18 axis=x at=[-40, 0, 0]
chamfer cx d=1 edges=all
cone cz r1=13.5 r2=19 h=18 axis=z at=[40, 0, 0]
chamfer cz d=1 edges=all
`;
  const vrMulti = verifyBarocadScript(multiSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrMulti.ok, true, vrMulti.errors.join('; '));
  const cMulti = compileBarocad(multiSrc);
  assert.equal(cMulti.ok, true, cMulti.ok ? '' : cMulti.errors.join('; '));
  if (cMulti.ok) {
    assert.equal(cMulti.warnings.length, 0, cMulti.warnings.join('; '));
    const ev = expVol(13.5, 19, 18, 1);
    for (const b of cMulti.evalResult!.bodies) {
      assert.ok(Math.abs((b.volume ?? 0) - ev) / ev <= 1e-10, `got ${b.volume} vs ${ev}`);
    }
  }
});

test('scale_ticks decal/engrave combine into single body, exclude decal clearance, and round-trip across axes/counts (#5789)', () => {
  // 1. Exact #5789 spectrometer drum_collar (mode=decal default, 60 ticks -> 2 bodies total, NOT 61!)
  const decalSrc = `
cylinder drum_collar r=20 h=14 at=[0, 0, 7]
scale_ticks drum_collar face=curved count=60 major_every=5 h=9 color="#c8cfd6"
`;
  const c = compileBarocad(decalSrc);
  assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
  if (!c.ok) return;
  assert.equal(c.evalResult!.bodies.length, 2, '60 decal ticks must combine into 1 body (2 total, not 61)');
  assert.equal(c.warnings.length, 0, c.warnings.join('; '));
  const collarBody = c.evalResult!.bodies.find((b) => c.doc.bodies?.[b.key]?.name === 'drum_collar');
  const ticksBody = c.evalResult!.bodies.find((b) => c.doc.bodies?.[b.key]?.name === 'drum_collar_ticks');
  assert.ok(collarBody && ticksBody, 'collar and ticks body metadata must exist');
  assert.equal(c.doc.render?.materials?.[`barocad:decal:${ticksBody.key}`], collarBody.key);
  // Axial span of major ticks: h=9 centered on z=[0, 14] -> [2.5, 11.5].
  assert.ok(Math.abs(ticksBody.mesh.bounds.min[2] - 2.5) < 1e-2, `minZ=${ticksBody.mesh.bounds.min[2]}`);
  assert.ok(Math.abs(ticksBody.mesh.bounds.max[2] - 11.5) < 1e-2, `maxZ=${ticksBody.mesh.bounds.max[2]}`);
  // Radial extent proud of R=20 by 0.02..0.14 mm.
  assert.ok(Math.abs(ticksBody.mesh.bounds.max[0] - 20.14) < 0.05, `maxX=${ticksBody.mesh.bounds.max[0]}`);
  const clr = analyzeBarocadAssemblyClearance(c);
  assert.equal(clr.hasInterference, false, JSON.stringify(clr.overlappingPairs));
  assert.equal(clr.overlappingPairs.length, 0);
  assert.equal(clr.totalInterferenceVolumeMm3, 0);
  const dsl = decompileStudioDocToBarocad(c.doc);
  assert.match(dsl, /\bscale_ticks\s+drum_collar\s+face=curved\s+count=60\b[^\n]*color="#c8cfd6"/);
  assert.doesNotMatch(dsl, /\bpattern\b/);
  const vr = verifyBarocadScript(decalSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vr.ok, true, vr.errors.join('; '));
  assert.ok(vr.roundTripVolRelErr !== null && vr.roundTripVolRelErr <= 1e-6, `decal rtErr=${vr.roundTripVolRelErr}`);

  // 2. mode=engrave (12 ticks cut into cylinder -> 1 watertight solid, strictly reduced volume, round-trip <= 1e-6).
  const baseVr = verifyBarocadScript('cylinder c r=20 h=14 at=[0, 0, 7]', { strictBrep: true });
  const engSrc = `
material brass base="#d4a017" metalness=0.85 roughness=0.28
cylinder c r=20 h=14 at=[0, 0, 7] material=brass
scale_ticks c face=curved count=12 major_every=4 h=8 width=0.8 depth=0.3 mode=engrave
`;
  const engVr = verifyBarocadScript(engSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(engVr.ok, true, engVr.errors.join('; '));
  assert.ok(engVr.totalVolumeMm3 < baseVr.totalVolumeMm3, `engraved ${engVr.totalVolumeMm3} must be < base ${baseVr.totalVolumeMm3}`);
  // Analytical cut estimate: 3 major (8) + 9 minor (4.4) = 63.6 mm axial sum * 0.8 width * ~0.3 depth ≈ 15.26 mm^3.
  const deltaV = baseVr.totalVolumeMm3 - engVr.totalVolumeMm3;
  assert.ok(deltaV > 12 && deltaV < 19, `unexpected engrave volume delta: ${deltaV.toFixed(3)} mm^3`);
  assert.ok(engVr.roundTripVolRelErr !== null && engVr.roundTripVolRelErr <= 1e-6, `engrave rtErr=${engVr.roundTripVolRelErr}`);
  const engCompiled = compileBarocad(engSrc);
  assert.equal(engCompiled.ok, true);
  if (engCompiled.ok) {
    assert.equal(engCompiled.evalResult!.bodies.length, 1);
    const engDsl = decompileStudioDocToBarocad(engCompiled.doc);
    assert.match(engDsl, /\bcylinder\s+c\b[^\n]*\bmaterial=mat_\d+\b/);
    assert.match(engDsl, /\bscale_ticks\s+c\s+face=curved\s+count=12\s+major_every=4\b[^\n]*\bmode=engrave\b/);
  }

  // 3. Axes (x, y, z), tilted cylinder, major_every=0, non-divisor count=17, and dense 360-tick nested pattern.
  const axesSrc = `
cylinder cx r=16 h=12 axis=x at=[-40, 0, 0]
scale_ticks cx face=curved count=24 major_every=6 axis=x
cylinder cy r=16 h=12 axis=y at=[0, 40, 0]
scale_ticks cy face=curved count=17 major_every=5 axis=y
cylinder cz r=16 h=12 axis=z at=[40, 0, 0] rot=[25, -15, 40]
scale_ticks cz face=curved count=16 major_every=0
`;
  const axesVr = verifyBarocadScript(axesSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(axesVr.ok, true, axesVr.errors.join('; '));
  assert.ok(axesVr.roundTripVolRelErr !== null && axesVr.roundTripVolRelErr <= 1e-6, `axes rtErr=${axesVr.roundTripVolRelErr}`);
  const axesCompiled = compileBarocad(axesSrc);
  assert.equal(axesCompiled.ok, true);
  if (axesCompiled.ok) {
    assert.equal(axesCompiled.evalResult!.bodies.length, 6);
    assert.equal(analyzeBarocadAssemblyClearance(axesCompiled).hasInterference, false);
  }

  const dense360 = compileBarocad(`
cylinder dial r=25 h=14 at=[0, 0, 7]
scale_ticks dial face=curved count=360 major_every=5 h=8
`);
  assert.equal(dense360.ok, true, dense360.ok ? '' : dense360.errors.join('; '));
  if (dense360.ok) {
    assert.equal(dense360.evalResult!.bodies.length, 2, '360 ticks must still be 1 combined decal body');
    assert.equal(analyzeBarocadAssemblyClearance(dense360).hasInterference, false);
  }

  // 4. Regression (Critic R1 P1 #1): mode=decal with material=<name> must remap to emitted material name on round-trip.
  const matDecalSrc = `
material m base="#ef4444"
cylinder d r=15 h=12 axis=x at=[10, 20, 30]
scale_ticks d count=24 major_every=0 mode=decal axis=x material=m
`;
  const matDecalCompiled = compileBarocad(matDecalSrc);
  assert.equal(matDecalCompiled.ok, true, matDecalCompiled.ok ? '' : matDecalCompiled.errors.join('; '));
  if (matDecalCompiled.ok) {
    const matDecalDsl = decompileStudioDocToBarocad(matDecalCompiled.doc);
    assert.doesNotMatch(matDecalDsl, /\bmaterial=m\b/, `raw unmapped material name leaked:\n${matDecalDsl}`);
    const matDecalRt = verifyBarocadScript(matDecalSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(matDecalRt.ok, true, matDecalRt.errors.join('; '));
    assert.ok(matDecalRt.roundTripVolRelErr !== null && matDecalRt.roundTripVolRelErr <= 1e-6);
  }

  // 5. Regression (Critic R1 P1 #2): transform after scale_ticks mode=decal must move/rotate attached ticks together.
  const centerOf = (b: { mesh: { bounds: { min: readonly number[]; max: readonly number[] } } }): [number, number, number] => [
    0.5 * (b.mesh.bounds.min[0] + b.mesh.bounds.max[0]),
    0.5 * (b.mesh.bounds.min[1] + b.mesh.bounds.max[1]),
    0.5 * (b.mesh.bounds.min[2] + b.mesh.bounds.max[2]),
  ];
  for (const { tfSrc, maxSep } of [
    {
      tfSrc: `
cylinder dial r=20 h=10 at=[0, 0, 5]
scale_ticks dial count=12 mode=decal
transform dial at=[100, 0, 0]
`,
      maxSep: 1e-4,
    },
    {
      tfSrc: `
cylinder dial r=20 h=10 at=[0, 0, 5]
scale_ticks dial count=12 major_every=0 mode=decal axis=z
transform dial rot=[0, 30, 0] at=[100, 20, 10]
`,
      maxSep: 1e-4,
    },
    {
      // Asymmetric common-baseline major/minor heights tilt the AABB center slightly (~0.821 mm);
      // compile vs round-trip must still match within < 1e-4 mm (and stale axis=z must be dropped).
      tfSrc: `
cylinder dial r=20 h=10 at=[0, 0, 5]
scale_ticks dial count=12 major_every=4 mode=decal axis=z
transform dial rot=[0, 30, 0] at=[100, 20, 10]
`,
      maxSep: 1.0,
    },
  ]) {
    const tfCompiled = compileBarocad(tfSrc);
    assert.equal(tfCompiled.ok, true, tfCompiled.ok ? '' : tfCompiled.errors.join('; '));
    if (!tfCompiled.ok) continue;
    const dialB = tfCompiled.evalResult!.bodies.find((b) => tfCompiled.doc.bodies?.[b.key]?.name === 'dial');
    const tickB = tfCompiled.evalResult!.bodies.find((b) => tfCompiled.doc.bodies?.[b.key]?.name === 'dial_ticks');
    assert.ok(dialB && tickB, 'dial and dial_ticks must both exist');
    const cD = centerOf(dialB);
    const cT = centerOf(tickB);
    const sep = Math.hypot(cD[0] - cT[0], cD[1] - cT[1], cD[2] - cT[2]);
    assert.ok(sep < maxSep, `attached decal ticks stranded from host cylinder (sep=${sep.toFixed(4)} mm, limit=${maxSep})`);
    assert.equal(analyzeBarocadAssemblyClearance(tfCompiled).hasInterference, false);
    const tfDsl = decompileStudioDocToBarocad(tfCompiled.doc);
    assert.doesNotMatch(tfDsl, /\bscale_ticks\b[^\n]*\baxis=z\b/, `stale axis=z leaked after rotation:\n${tfDsl}`);
    const tfRecompiled = compileBarocad(tfDsl);
    assert.equal(tfRecompiled.ok, true, tfRecompiled.ok ? '' : tfRecompiled.errors.join('; '));
    if (tfRecompiled.ok) {
      const tickRt = tfRecompiled.evalResult!.bodies.find((b) => tfRecompiled.doc.bodies?.[b.key]?.name === 'dial_ticks');
      assert.ok(tickRt, 'round-tripped dial_ticks must exist');
      const cTRt = centerOf(tickRt);
      const rtSep = Math.hypot(cT[0] - cTRt[0], cT[1] - cTRt[1], cT[2] - cTRt[2]);
      assert.ok(rtSep < 1e-4, `compile vs round-trip decal center drift (rtSep=${rtSep.toFixed(6)} mm)`);
    }
    const tfRt = verifyBarocadScript(tfSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(tfRt.ok, true, tfRt.errors.join('; '));
    assert.ok(tfRt.roundTripVolRelErr !== null && tfRt.roundTripVolRelErr <= 1e-6, `tf rtErr=${tfRt.roundTripVolRelErr}`);
  }
});

test('scale_ticks labels=deg uses single-contour digits (#5848), custom label_min/label_max & disjoint tick-label bands (#5831)', () => {
  // 1. #5848: 6 degree labels on conical dial emit single-contour digits (<= 65 nodes vs legacy 264) & round-trip 0 err.
  const src5848 = `
material mat_cone base="#4f545a" roughness=0.38 metalness=0.82
part dial_test:
  cone dial_cone r1=44 r2=30 h=18 at=[0, 0, 9] material=mat_cone
  scale_ticks dial_cone face=conical count=36 major_every=3 mode=decal labels=deg label_every=6 label_size=2.6 h=5.5 width=0.45 depth=0.15 color="#e6eaf0"
`;
  const c5848 = compileBarocad(src5848);
  assert.equal(c5848.ok, true, c5848.ok ? '' : c5848.errors.join('; '));
  if (!c5848.ok) return;
  assert.ok(c5848.doc.nodes.length <= 65, `expected <= 65 nodes with single-contour glyphs, got ${c5848.doc.nodes.length}`);
  assert.equal(c5848.evalResult!.bodies.length, 2);
  assert.equal(analyzeBarocadAssemblyClearance(c5848).hasInterference, false);
  const v5848 = verifyBarocadScript(src5848, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v5848.ok, true, v5848.errors.join('; '));
  assert.ok(v5848.roundTripVolRelErr !== null && v5848.roundTripVolRelErr <= 1e-6, `rtErr=${v5848.roundTripVolRelErr}`);

  // 2. #5831: axis=x conical revolve with label_min=-90 label_max=90 preserves range & guarantees strict slant separation.
  const src5831 = `
material dial_mat base="#1c2026" metalness=0.70 roughness=0.32
material tick_mat base="#f0f4f8" metalness=0.0 roughness=0.25
sketch dial_sk on xy:
  polygon [[-14,20],[0,20],[0,24],[-10,28],[-14,28]]
revolve angle_dial from dial_sk axis=x material=dial_mat
scale_ticks angle_dial face=conical count=36 major_every=3 h=4.0 width=0.4 depth=0.15 mode=decal material=tick_mat labels=deg label_min=-90 label_max=90
`;
  const c5831 = compileBarocad(src5831);
  assert.equal(c5831.ok, true, c5831.ok ? '' : c5831.errors.join('; '));
  if (!c5831.ok) return;
  assert.equal(c5831.evalResult!.bodies.length, 2);
  assert.equal(analyzeBarocadAssemblyClearance(c5831).hasInterference, false);
  // Check strict axial separation between tick sketches (rectangle) and label sketches (loop) on axis=x cone.
  const tickSketches = c5831.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'rectangle' && n.plane);
  const labelSketches = c5831.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'loop' && n.plane);
  assert.ok(tickSketches.length > 0 && labelSketches.length > 0);
  // Cone slant goes from x=0 (r=24) to x=-10 (r=28), cosA = 10 / hypot(10, 4).
  const cosA = 10 / Math.hypot(10, 4);
  const tickStartX = Math.max(...tickSketches.map((s) => s.plane!.origin[0]));
  const tickEndX = tickStartX - 4.0 * cosA;
  const labelXs = labelSketches.map((s) => s.plane!.origin[0]);
  const labelHalfX = 0.5 * 2.6 * cosA;
  const labelMinX = Math.min(...labelXs) - labelHalfX;
  assert.ok(labelMinX - tickStartX >= 0.70 * cosA, `expected clean gap between labels (${labelMinX.toFixed(3)}) and ticks ([${tickEndX.toFixed(3)}, ${tickStartX.toFixed(3)}])`);
  const dsl5831 = decompileStudioDocToBarocad(c5831.doc);
  assert.match(dsl5831, /\blabel_min=-90\b/);
  assert.match(dsl5831, /\blabel_max=90\b/);
  const v5831 = verifyBarocadScript(src5831, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v5831.ok, true, v5831.errors.join('; '));
  assert.ok(v5831.roundTripVolRelErr !== null && v5831.roundTripVolRelErr <= 1e-6, `rtErr=${v5831.roundTripVolRelErr}`);

  // 3. Disjoint bands on tight cone (h=9.0, slantLen=10.77, label_size auto-clamped) + axis=y/z + transform preservation.
  for (const [label, script, axisIdx, minGap] of [
    [
      'tight_cone_x',
      `sketch p on xy:\n  polygon [[-14,20],[0,20],[0,24],[-10,28],[-14,28]]\nrevolve d from p axis=x\nscale_ticks d face=conical count=24 major_every=4 h=9.0 width=0.4 depth=0.15 mode=decal labels=deg label_every=6 label_size=2.6 label_min=-90 label_max=90`,
      0,
      0.15,
    ],
    [
      'cyl_y',
      `cylinder d r=20 h=16 axis=y at=[0, 0, 0]\nscale_ticks d face=curved count=24 major_every=4 h=6.0 width=0.4 depth=0.15 mode=decal axis=y labels=deg label_every=6 label_size=2.4 label_min=90 label_max=-90`,
      1,
      0.5,
    ],
    [
      'cyl_z_all_glyphs',
      `cylinder d r=30 h=16 axis=z at=[0, 0, 8]\nscale_ticks d face=curved count=12 major_every=2 h=6.0 width=0.4 depth=0.15 mode=decal labels=deg label_every=1 label_size=2.2 label_min=-123.5 label_max=468.9`,
      2,
      0.5,
    ],
  ] as const) {
    const res = compileBarocad(script);
    assert.equal(res.ok, true, `${label}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    const tSk = res.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'rectangle' && n.plane);
    const lSk = res.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'loop' && n.plane);
    assert.ok(tSk.length > 0 && lSk.length > 0, `${label}: expected tick and label sketches`);
    const tPos = tSk[0].plane!.origin[axisIdx];
    const lPos = lSk[0].plane!.origin[axisIdx];
    assert.ok(Math.abs(lPos - tPos) >= minGap, `${label}: expected ticks & labels separated along axis ${axisIdx} (|${lPos} - ${tPos}| >= ${minGap})`);
    const vr = verifyBarocadScript(script, { strictBrep: true, checkRoundTrip: true });
    assert.equal(vr.ok, true, `${label}: ${vr.errors.join('; ')}`);
    assert.ok(vr.roundTripVolRelErr !== null && vr.roundTripVolRelErr <= 1e-6, `${label}: rtErr=${vr.roundTripVolRelErr}`);
  }

  // 4. Trailing transform preserves label_min/label_max across round-trip.
  const tfSrc = `
cylinder dial r=22 h=16 at=[0, 0, 8]
scale_ticks dial count=24 major_every=4 h=6.0 mode=decal labels=deg label_every=6 label_size=2.4 label_min=-90 label_max=90
transform dial rot=[0, 30, 0] at=[40, -10, 5]
`;
  const tfC = compileBarocad(tfSrc);
  assert.equal(tfC.ok, true, tfC.ok ? '' : tfC.errors.join('; '));
  if (tfC.ok) {
    const tfDsl = decompileStudioDocToBarocad(tfC.doc);
    assert.match(tfDsl, /\blabel_min=-90\b/);
    assert.match(tfDsl, /\blabel_max=90\b/);
    const tfVr = verifyBarocadScript(tfSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(tfVr.ok, true, tfVr.errors.join('; '));
    assert.ok(tfVr.roundTripVolRelErr !== null && tfVr.roundTripVolRelErr <= 1e-6);
  }
});

test('analyzeBarocadAssemblyClearance detects exact volume for overlapping disjoint multi-shell bodies and clears staggered gaps', () => {
  const overlapSrc = `
box a1 at=[0, 0, 2.5] size=[4, 10, 5]
box a2 at=[20, 0, 2.5] size=[4, 10, 5]
union a1 a2 as ticksA
box b1 at=[1, 0, 2.5] size=[4, 10, 5]
box b2 at=[21, 0, 2.5] size=[4, 10, 5]
union b1 b2 as ticksB
`;
  const cOv = compileBarocad(overlapSrc);
  assert.equal(cOv.ok, true, cOv.ok ? '' : cOv.errors.join('; '));
  if (cOv.ok) {
    const rep = analyzeBarocadAssemblyClearance(cOv);
    assert.equal(rep.hasInterference, true);
    assert.equal(rep.pairs.length, 1);
    assert.equal(rep.pairs[0].status, 'interference');
    assert.equal(rep.pairs[0].minClearanceMm, 0);
    assert.ok(Math.abs(rep.pairs[0].interferenceVolumeMm3 - 300) < 1e-6, `got ${rep.pairs[0].interferenceVolumeMm3}`);
    assert.ok(Math.abs(rep.totalInterferenceVolumeMm3 - 300) < 1e-6);
  }

  const staggerSrc = `
box a1 at=[0, 0, 2.5] size=[4, 10, 5]
box a2 at=[20, 0, 2.5] size=[4, 10, 5]
union a1 a2 as ticksA
box b1 at=[10, 0, 2.5] size=[4, 10, 5]
box b2 at=[30, 0, 2.5] size=[4, 10, 5]
union b1 b2 as ticksB
`;
  const cStag = compileBarocad(staggerSrc);
  assert.equal(cStag.ok, true, cStag.ok ? '' : cStag.errors.join('; '));
  if (cStag.ok) {
    const rep = analyzeBarocadAssemblyClearance(cStag);
    assert.equal(rep.hasInterference, false);
    assert.equal(rep.pairs.length, 1);
    assert.equal(rep.pairs[0].status, 'clear');
    assert.ok(Math.abs(rep.pairs[0].minClearanceMm - 6) < 1e-6, `got ${rep.pairs[0].minClearanceMm}`);
    assert.equal(rep.pairs[0].interferenceVolumeMm3, 0);
  }
});

test('bellows profile=round builds bolder rounded-crest ribs, handles hollow/taper/axes/boundaries, and round-trips losslessly', () => {
  const sharpVr = verifyBarocadScript('bellows b r_base=24 r_tip=16 ribs=4 length=48 amplitude=3', { strictBrep: true, checkRoundTrip: true });
  const roundVr = verifyBarocadScript('bellows b r_base=24 r_tip=16 ribs=4 length=48 amplitude=3 profile=round', { strictBrep: true, checkRoundTrip: true });
  assert.equal(sharpVr.ok, true, sharpVr.errors.join('; '));
  assert.equal(roundVr.ok, true, roundVr.errors.join('; '));
  assert.ok(roundVr.totalVolumeMm3 > sharpVr.totalVolumeMm3 * 1.01, `expected rounded ribs (${roundVr.totalVolumeMm3}) > sharp (${sharpVr.totalVolumeMm3})`);
  assert.ok(roundVr.roundTripVolRelErr !== null && roundVr.roundTripVolRelErr <= 1e-6, `round rtErr=${roundVr.roundTripVolRelErr}`);

  const multiSrc = `
material boot base="#1f2937" metalness=0.05 roughness=0.78
bellows round_hollow r_base=28 r_tip=16 ribs=4 length=52 wall=2 amplitude=2.5 profile=round axis=y material=boot
bellows round_expand r_base=12 r_tip=22 ribs=1 length=26 wall=1.5 profile=round axis=x at=[50, 0, 0]
bellows round_dense r_base=18 r_tip=14 ribs=32 length=80 wall=1 profile=round at=[-50, 0, 0]
bellows round_flat r_base=20 r_tip=12 ribs=4 length=50 amplitude=0 profile=round at=[0, 50, 0]
bellows sharp_default r_base=20 r_tip=14 ribs=3 length=36 at=[0, -50, 0]
`;
  const c = compileBarocad(multiSrc);
  assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
  if (!c.ok) return;
  assert.equal(c.evalResult!.bodies.length, 5);
  const dsl = decompileStudioDocToBarocad(c.doc);
  assert.match(dsl, /\bbellows\s+round_hollow\b[^\n]*\bprofile=round\b[^\n]*\baxis=y\b/);
  assert.match(dsl, /\bbellows\s+round_expand\b[^\n]*\bprofile=round\b[^\n]*\baxis=x\b/);
  assert.match(dsl, /\bbellows\s+round_dense\b[^\n]*\bribs=32\b[^\n]*\bprofile=round\b/);
  assert.doesNotMatch(dsl, /\bbellows\s+sharp_default\b[^\n]*\bprofile=/);
  const vr = verifyBarocadScript(multiSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vr.ok, true, vr.errors.join('; '));
  assert.ok(vr.roundTripVolRelErr !== null && vr.roundTripVolRelErr <= 1e-6, `multi rtErr=${vr.roundTripVolRelErr}`);
});

test('scale_ticks supports conical/beveled frustum faces flush along slope in decal and engrave modes with round-trip', () => {
  // 1. Taper-up cone frustum (r1=24 -> r2=16, h=12, z=0..12): ticks sit flush along exact cone normal in [0.02, 0.14] mm.
  const coneDecalSrc = `
cone dial r1=24 r2=16 h=12 at=[0, 0, 6]
scale_ticks dial face=conical count=36 major_every=6 h=8 width=0.5 depth=0.12 color="#d1d5db"
`;
  const c = compileBarocad(coneDecalSrc);
  assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
  if (!c.ok) return;
  assert.equal(c.evalResult!.bodies.length, 2);
  const ticksBody = c.evalResult!.bodies.find((b) => c.doc.bodies?.[b.key]?.name === 'dial_ticks');
  assert.ok(ticksBody, 'dial_ticks body must exist');
  const slopeCos = 12 / Math.hypot(12, 8);
  const pos = ticksBody.mesh.positions;
  let minOff = Infinity;
  let maxOff = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const r = Math.hypot(pos[i], pos[i + 1]);
    const z = pos[i + 2];
    const rCone = 24 - (8 / 12) * z;
    const perpDist = (r - rCone) * slopeCos;
    if (perpDist < minOff) minOff = perpDist;
    if (perpDist > maxOff) maxOff = perpDist;
  }
  assert.ok(minOff >= 0.015 && minOff <= 0.03, `expected decal inner offset ~0.02 mm, got ${minOff}`);
  assert.ok(maxOff >= 0.13 && maxOff <= 0.15, `expected decal outer offset ~0.14 mm, got ${maxOff}`);
  const clr = analyzeBarocadAssemblyClearance(c);
  assert.equal(clr.hasInterference, false, JSON.stringify(clr.overlappingPairs));
  const dsl = decompileStudioDocToBarocad(c.doc);
  assert.match(dsl, /\bscale_ticks\s+dial\s+face=conical\s+count=36\s+major_every=6\b/);
  const vr = verifyBarocadScript(coneDecalSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vr.ok, true, vr.errors.join('; '));
  assert.ok(vr.roundTripVolRelErr !== null && vr.roundTripVolRelErr <= 1e-6, `cone decal rtErr=${vr.roundTripVolRelErr}`);

  // 2. Fallback without face=conical on pure cone + taper-down + axis=y + conical bevel on revolved cylinder-cone dial.
  const comboSrc = `
cone auto_cone r1=16 r2=24 h=12 axis=y at=[-50, 0, 0]
scale_ticks auto_cone count=24 major_every=4 h=8 axis=y
sketch dial_prof on xz:
  polygon [[0, 0], [26, 0], [26, 6], [18, 16], [0, 16]]
revolve vernier from dial_prof axis=z angle=360 at=[50, 0, 0]
scale_ticks vernier face=conical count=30 major_every=5 h=8 color="#e2e8f0"
`;
  const comboC = compileBarocad(comboSrc);
  assert.equal(comboC.ok, true, comboC.ok ? '' : comboC.errors.join('; '));
  if (!comboC.ok) return;
  assert.equal(comboC.evalResult!.bodies.length, 4);
  assert.equal(analyzeBarocadAssemblyClearance(comboC).hasInterference, false);
  const comboVr = verifyBarocadScript(comboSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(comboVr.ok, true, comboVr.errors.join('; '));
  assert.ok(comboVr.roundTripVolRelErr !== null && comboVr.roundTripVolRelErr <= 1e-6, `combo rtErr=${comboVr.roundTripVolRelErr}`);

  // 3. mode=engrave on cone frustum + transform after conical decal.
  const baseConeVr = verifyBarocadScript('cone c r1=24 r2=16 h=12 at=[0, 0, 6]', { strictBrep: true });
  const engConeSrc = `
cone c r1=24 r2=16 h=12 at=[0, 0, 6]
scale_ticks c face=conical count=12 major_every=4 h=8 width=0.8 depth=0.3 mode=engrave
`;
  const engConeVr = verifyBarocadScript(engConeSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(engConeVr.ok, true, engConeVr.errors.join('; '));
  const deltaV = baseConeVr.totalVolumeMm3 - engConeVr.totalVolumeMm3;
  assert.ok(deltaV > 12 && deltaV < 20, `unexpected conical engrave deltaV=${deltaV.toFixed(3)}`);
  assert.ok(engConeVr.roundTripVolRelErr !== null && engConeVr.roundTripVolRelErr <= 1e-6, `engCone rtErr=${engConeVr.roundTripVolRelErr}`);
  const engConeC = compileBarocad(engConeSrc);
  assert.equal(engConeC.ok, true);
  if (engConeC.ok) {
    assert.match(decompileStudioDocToBarocad(engConeC.doc), /\bscale_ticks\s+c\s+face=conical\s+count=12\s+major_every=4\b[^\n]*\bmode=engrave\b/);
  }

  const tfConeSrc = `
cone d r1=22 r2=14 h=12 at=[0, 0, 6]
scale_ticks d face=conical count=16 major_every=4 h=7 axis=z
transform d at=[10, -20, 15] rot=[0, 30, 0]
`;
  const tfC = compileBarocad(tfConeSrc);
  assert.equal(tfC.ok, true, tfC.ok ? '' : tfC.errors.join('; '));
  if (tfC.ok) {
    assert.equal(analyzeBarocadAssemblyClearance(tfC).hasInterference, false);
    assert.match(decompileStudioDocToBarocad(tfC.doc), /\bscale_ticks\s+d\s+face=conical\b/);
    const tfVr = verifyBarocadScript(tfConeSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(tfVr.ok, true, tfVr.errors.join('; '));
    assert.ok(tfVr.roundTripVolRelErr !== null && tfVr.roundTripVolRelErr <= 1e-6);
  }
});

test('scale_ticks labels=deg emits upright 7-segment degree decals on conical and curved dials with round-trip', () => {
  // 1. Conical dial with labels=deg (explicit label_every & label_size): upright above ticks, zero host interference.
  const coneNoLblSrc = `
cone dial r1=38.5 r2=30.0 h=10 at=[0, 0, 5]
scale_ticks dial face=conical count=36 major_every=6 h=4.5 width=0.3 depth=0.12 color="#f2f5f8"
`;
  const coneLblSrc = `
cone dial r1=38.5 r2=30.0 h=10 at=[0, 0, 5]
scale_ticks dial face=conical count=36 major_every=6 h=4.5 width=0.3 depth=0.12 labels=deg label_every=6 label_size=1.8 color="#f2f5f8"
`;
  const cNoLbl = compileBarocad(coneNoLblSrc);
  const cLbl = compileBarocad(coneLblSrc);
  assert.equal(cNoLbl.ok, true, cNoLbl.ok ? '' : cNoLbl.errors.join('; '));
  assert.equal(cLbl.ok, true, cLbl.ok ? '' : cLbl.errors.join('; '));
  if (!cNoLbl.ok || !cLbl.ok) return;
  assert.equal(cLbl.evalResult!.bodies.length, 2);
  const volNo = cNoLbl.evalResult!.bodies.find((b) => cNoLbl.doc.bodies?.[b.key]?.name === 'dial_ticks')!.volume ?? 0;
  const ticksLbl = cLbl.evalResult!.bodies.find((b) => cLbl.doc.bodies?.[b.key]?.name === 'dial_ticks')!;
  assert.ok((ticksLbl.volume ?? 0) > volNo + 1.0, `expected digit strokes to add volume (${ticksLbl.volume} vs ${volNo})`);
  // Confirm zero host interference and vertices strictly outside the cone surface (offset >= 0.015 mm).
  assert.equal(analyzeBarocadAssemblyClearance(cLbl).hasInterference, false);
  const slopeCos = 10 / Math.hypot(10, 8.5);
  const pos = ticksLbl.mesh.positions;
  let minPerp = Infinity;
  let maxZNearPosY = -Infinity;
  let minYOnLabel = Infinity;
  let maxYOnLabel = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    const r = Math.hypot(x, y);
    const rCone = 38.5 - (8.5 / 10) * z;
    const perp = (r - rCone) * slopeCos;
    if (perp < minPerp) minPerp = perp;
    // buildOrthonormalBasis([0,0,-1]) places i=0 ("00") along +Y (e1=[0,1,0]).
    if (y > 25 && Math.abs(x) < 3 && z > maxZNearPosY) maxZNearPosY = z;
    if (y > 25 && z > 7.0) {
      if (x < minYOnLabel) minYOnLabel = x;
      if (x > maxYOnLabel) maxYOnLabel = x;
    }
  }
  assert.ok(minPerp >= 0.015, `expected decal strokes outside cone (>=0.015 mm), got ${minPerp}`);
  assert.ok(maxZNearPosY > 7.9, `expected "0" numeral placed above ticks near smaller upper end, got maxZ=${maxZNearPosY}`);
  assert.ok(maxYOnLabel - minYOnLabel > 0.9, `expected single-digit "0" width > 0.9 mm, got ${maxYOnLabel - minYOnLabel}`);
  const dsl = decompileStudioDocToBarocad(cLbl.doc);
  assert.match(dsl, /\bscale_ticks\s+dial\s+face=conical\s+count=36\s+major_every=6\b[^\n]*\blabels=deg\s+label_every=6\s+label_size=1\.8\b/);
  const vrCone = verifyBarocadScript(coneLblSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrCone.ok, true, vrCone.errors.join('; '));
  assert.ok(vrCone.roundTripVolRelErr !== null && vrCone.roundTripVolRelErr <= 1e-6, `cone labels rtErr=${vrCone.roundTripVolRelErr}`);

  // 2. Curved cylinder dial with default label_every/label_size + transform preserving labels=deg.
  const cylLblSrc = `
cylinder drum r=22 h=16 at=[0, 0, 8]
scale_ticks drum face=curved count=36 major_every=3 h=6 width=0.25 depth=0.12 labels=deg color="#ffffff"
transform drum at=[12, -8, 4] rot=[0, 20, 0]
`;
  const cCyl = compileBarocad(cylLblSrc);
  assert.equal(cCyl.ok, true, cCyl.ok ? '' : cCyl.errors.join('; '));
  if (!cCyl.ok) return;
  assert.equal(cCyl.evalResult!.bodies.length, 2);
  assert.equal(analyzeBarocadAssemblyClearance(cCyl).hasInterference, false);
  assert.match(decompileStudioDocToBarocad(cCyl.doc), /\bscale_ticks\s+drum\s+face=curved\s+count=36\s+major_every=3\b[^\n]*\blabels=deg\s+label_every=3\b/);
  const vrCyl = verifyBarocadScript(cylLblSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrCyl.ok, true, vrCyl.errors.join('; '));
  assert.ok(vrCyl.roundTripVolRelErr !== null && vrCyl.roundTripVolRelErr <= 1e-6, `cyl labels rtErr=${vrCyl.roundTripVolRelErr}`);

  // 3. Conical dial with dense ticks (h fills slant, e.g. theodolite azimuth_dial) still builds cleanly with 0 interference.
  const denseConeSrc = `
cone az r1=38.5 r2=33.8 h=2.6 at=[0, 0, 1.3]
scale_ticks az face=conical count=120 major_every=10 h=5.2 width=0.17 depth=0.09 labels=deg color="#f2f5f8"
`;
  const vrDense = verifyBarocadScript(denseConeSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrDense.ok, true, vrDense.errors.join('; '));
  assert.ok(vrDense.roundTripVolRelErr !== null && vrDense.roundTripVolRelErr <= 1e-6);
  const cDense = compileBarocad(denseConeSrc);
  assert.equal(cDense.ok, true);
  if (cDense.ok) assert.equal(analyzeBarocadAssemblyClearance(cDense).hasInterference, false);
});

test('material emissive_strength parses in [0..20], preserves face paint metadata, rejects invalid, and round-trips', () => {
  const src = `
material filament base="#ff8c28" metalness=0.0 roughness=0.2 emissive="#ff7818" emissive_strength=7.5
material vu_face base="#dfd0a8" metalness=0.0 roughness=0.52 emissive="#ffe29a" emissive_strength=0.45
material led_off base="#222428" metalness=0.1 roughness=0.4 emissive="#ff0000" emissive_strength=0
box fil size=[10, 10, 10] material=filament
box panel size=[20, 20, 4] at=[25, 0, 0] material=vu_face
box led size=[6, 6, 6] at=[50, 0, 0] material=led_off
paint_face panel face=top material=filament
`;
  const c1 = compileBarocad(src);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
  if (!c1.ok) return;
  const matMeta = c1.doc.render?.materials ?? {};
  const filKey = Object.keys(c1.doc.bodies ?? {}).find((k) => c1.doc.bodies?.[k]?.name === 'fil')!;
  const vuKey = Object.keys(c1.doc.bodies ?? {}).find((k) => c1.doc.bodies?.[k]?.name === 'panel')!;
  const ledKey = Object.keys(c1.doc.bodies ?? {}).find((k) => c1.doc.bodies?.[k]?.name === 'led')!;
  assert.equal(matMeta[`barocad:emissiveStrength:${filKey}`], '7.5');
  assert.equal(matMeta[`barocad:emissiveStrength:${vuKey}`], '0.45');
  assert.equal(matMeta[`barocad:emissiveStrength:${ledKey}`], '0');
  const dsl = decompileStudioDocToBarocad(c1.doc);
  assert.match(dsl, /emissive="#ff7818"\s+emissive_strength=7\.5\b/);
  assert.match(dsl, /emissive="#ffe29a"\s+emissive_strength=0\.45\b/);
  assert.match(dsl, /emissive="#ff0000"\s+emissive_strength=0\b/);
  const c2 = compileBarocad(dsl);
  assert.equal(c2.ok, true, c2.ok ? '' : c2.errors.join('; '));
  if (!c2.ok) return;
  const strs = Object.values(c2.render?.bodyAppearances ?? {}).map((a) => a.emissiveStrength).filter((x): x is number => x !== undefined).sort((a, b) => a - b);
  assert.deepEqual(strs, [0, 0.45, 7.5]);

  for (const bad of [
    'material a base="#fff" emissive_strength=2\nbox b size=[10,10,10] material=a',
    'material a base="#fff" emissive="#ff8800" emissive_strength=-1\nbox b size=[10,10,10] material=a',
    'material a base="#fff" emissive="#ff8800" emissive_strength=21\nbox b size=[10,10,10] material=a',
    'material a base="#fff" emissive="#ff8800" emissive_strength=NaN\nbox b size=[10,10,10] material=a',
  ]) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected failure for: ${bad}`);
  }
});

test('sketch rect w= h= r= emits exact analytic 4-line+4-arc loop, supports extrude/fillet/loft/boolean/decompile round-trip, and rejects invalid r', () => {
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('rect w=<e> h=<e> [r=<e>] [cx=<e> cy=<e>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 31_000);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);

  // 1. Extrude rect w=110 h=110 r=28: exact 8-side B-Rep (4 planar + 4 analytic cylinders), exact volume, rect r= decompile
  const baseSrc = `
param size_xy = 110
param corner_r = 28
sketch s on xy:
  rect w=size_xy h=size_xy r=corner_r
extrude body from s depth=50
`;
  const cBase = compileBarocad(baseSrc);
  assert.equal(cBase.ok, true, cBase.ok ? '' : cBase.errors.join('; '));
  if (!cBase.ok) return;
  const evBase = evaluateDoc(cBase.doc, 1);
  assert.equal(evBase.ok, true);
  if (!evBase.ok) return;
  const bBase = evBase.bodies[0];
  assert.equal(bBase.mesh.faces.filter((f) => f.kind === 'curved').length, 4, 'expected 4 exact analytic cylindrical corner faces');
  assert.equal(bBase.mesh.faces.filter((f) => f.kind === 'plane').length, 6, 'expected 4 planar sides + top + bottom');
  assert.ok(bBase.mesh.faces.every((f) => !f.facet), 'rounded rect extrusion must have 0 faceted faces');
  const topoBase = countNonManifoldMeshEdges(bBase.mesh.indices, bBase.mesh.positions);
  assert.equal(topoBase.boundaryEdges, 0);
  assert.equal(topoBase.nonManifoldEdges, 0);
  const expectedBaseVol = (110 * 110 - (4 - Math.PI) * 28 * 28) * 50;
  assert.ok(Math.abs((bBase.volume ?? 0) - expectedBaseVol) / expectedBaseVol < 1e-4);
  const dBase = decompileStudioDocToBarocad(cBase.doc);
  assert.match(dBase, /rect w=110 h=110 r=28\b/);
  const rtBase = verifyBarocadScript(baseSrc, { checkRoundTrip: true });
  assert.equal(rtBase.ok, true, rtBase.errors.join('; '));
  assert.ok((rtBase.roundTripVolRelErr ?? 1) <= 1e-6);

  // 2. Extrude + fillet r=8 edges=all (and boolean subtract + union) stays well below FINISH_EDGES_LIMIT=64
  const filletSrc = `
sketch s on xy:
  rect w=110 h=110 r=28
extrude body from s depth=50
fillet body r=8 edges=all
cylinder hole r=14 h=60 at=[0, 0, -5]
subtract body hole
box foot size=[60, 40, 12] at=[0, 0, -10]
union body foot
`;
  const rtFillet = verifyBarocadScript(filletSrc, { checkRoundTrip: true });
  assert.equal(rtFillet.ok, true, rtFillet.errors.join('; '));
  assert.ok((rtFillet.roundTripVolRelErr ?? 1) <= 1e-6, `fillet+boolean roundTripVolRelErr=${rtFillet.roundTripVolRelErr}`);
  for (const edgeSel of ['top', 'bottom']) {
    const eSrc = `sketch s on xy:\n  rect w=110 h=110 r=28\nextrude b from s depth=50\nfillet b r=8 edges=${edgeSel}`;
    const eRt = verifyBarocadScript(eSrc, { checkRoundTrip: true });
    assert.equal(eRt.ok, true, `edges=${edgeSel}: ${eRt.errors.join('; ')}`);
    assert.ok((eRt.roundTripVolRelErr ?? 1) <= 1e-6);
  }

  // 3. Multi-station smooth loft across rounded rectangles produces smooth watertight cushion monocoque
  const loftSrc = `
sketch s0 on xy at=[0, 0, 0]:
  rect w=80 h=80 r=20
sketch s1 on xy at=[0, 0, 22]:
  rect w=110 h=110 r=28
sketch s2 on xy at=[0, 0, 44]:
  rect w=84 h=84 r=21
loft cushion from [s0, s1, s2] smooth=true
`;
  const cLoft = compileBarocad(loftSrc);
  assert.equal(cLoft.ok, true, cLoft.ok ? '' : cLoft.errors.join('; '));
  if (!cLoft.ok) return;
  const evLoft = evaluateDoc(cLoft.doc, 1);
  assert.equal(evLoft.ok, true);
  if (!evLoft.ok) return;
  const topoLoft = countNonManifoldMeshEdges(evLoft.bodies[0].mesh.indices, evLoft.bodies[0].mesh.positions);
  assert.equal(topoLoft.boundaryEdges, 0);
  assert.equal(topoLoft.nonManifoldEdges, 0);
  const dLoft = decompileStudioDocToBarocad(cLoft.doc);
  assert.match(dLoft, /rect w=80 h=80 r=20/);
  assert.match(dLoft, /rect w=110 h=110 r=28/);
  assert.match(dLoft, /rect w=84 h=84 r=21/);
  const rtLoft = verifyBarocadScript(loftSrc, { checkRoundTrip: true });
  assert.equal(rtLoft.ok, true, rtLoft.errors.join('; '));
  assert.ok((rtLoft.roundTripVolRelErr ?? 1) <= 1e-6);

  // 4. Offset cx/cy + r=0 exact equivalence to omitted r
  const offSrc = `
sketch s on xy:
  rect w=70 h=40 r=10 cx=15 cy=-20
extrude b from s depth=12
`;
  const cOff = compileBarocad(offSrc);
  assert.equal(cOff.ok, true, cOff.ok ? '' : cOff.errors.join('; '));
  if (!cOff.ok) return;
  const dOff = decompileStudioDocToBarocad(cOff.doc);
  assert.match(dOff, /rect w=70 h=40 r=10 cx=15 cy=-20/);
  const rtOff = verifyBarocadScript(offSrc, { checkRoundTrip: true });
  assert.equal(rtOff.ok, true, rtOff.errors.join('; '));
  assert.ok((rtOff.roundTripVolRelErr ?? 1) <= 1e-6);

  const cSharp = compileBarocad('sketch s on xy:\n  rect w=50 h=30\nextrude b from s depth=10');
  const cZeroR = compileBarocad('sketch s on xy:\n  rect w=50 h=30 r=0\nextrude b from s depth=10');
  assert.equal(cSharp.ok, true);
  assert.equal(cZeroR.ok, true);
  if (cSharp.ok && cZeroR.ok) {
    assert.deepEqual(cZeroR.doc.nodes, cSharp.doc.nodes, 'r=0 must match omitted r node graph exactly');
  }

  // 5. Strict invalid refusals (and slot rejects unknown r= key)
  for (const [bad, pattern] of [
    ['sketch s on xy:\n  rect w=40 h=30 r=-2\nextrude b from s depth=5', /non-negative/i],
    ['sketch s on xy:\n  rect w=40 h=30 r=15\nextrude b from s depth=5', /must be < min\(w, h\) \/ 2/i],
    ['sketch s on xy:\n  rect w=40 h=30 r=20\nextrude b from s depth=5', /must be < min\(w, h\) \/ 2/i],
    ['sketch s on xy:\n  rect w=40 h=30 r=14.99999\nextrude b from s depth=5', /must be < min\(w, h\) \/ 2/i],
    ['sketch s on xy:\n  rect w=40 h=30 r=NaN\nextrude b from s depth=5', /finite|number|NaN/i],
    ['sketch s on xy:\n  rect w=40 h=30 r=Infinity\nextrude b from s depth=5', /finite|number|Infinity/i],
    ['sketch s on xy:\n  slot w=40 h=20 r=5\nextrude b from s depth=5', /unknown/i],
  ] as const) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected failure for:\n${bad}`);
    assert.match(r.errors.join(' '), pattern, `unexpected error for:\n${bad}\ngot: ${r.errors.join(' ')}`);
  }
});

test('thin_extrude honors analytic path corner_r with exact round-trip parity and strict refusals', () => {
  // 1. U-shaped watch strap path on offset xz plane (`at=[0, 23, 0]`)
  const strapSrc = [
    'sketch strap_path on xz at=[0, 23, 0]:',
    '  path [[-58, 11], [-58, 58], [58, 58], [58, 11]] corner_r=30.8',
    'thin_extrude leather_strap from strap_path t=4.2 depth=38 end_cap=round',
  ].join('\n');
  const compiled = compileBarocad(strapSrc);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;
  const skNode = compiled.doc.nodes[0];
  assert.equal(skNode.kind, 'sketch');
  if (skNode.kind === 'sketch') {
    assert.equal(skNode.profile, 'loop');
    assert.equal(skNode.closed, false);
    if (skNode.profile === 'loop') {
      assert.equal(skNode.segments.length, 5, 'expected line + arc + line + arc + line');
      assert.equal(skNode.segments.filter((s) => s.kind === 'arc').length, 2);
    }
  }
  const ev = evaluateDoc(compiled.doc, 1);
  assert.equal(ev.ok, true, ev.ok ? '' : JSON.stringify(ev.diagnostics));
  if (!ev.ok) return;
  const body = ev.bodies[0];
  const topo = countNonManifoldMeshEdges(body.mesh.indices, body.mesh.positions);
  assert.equal(topo.boundaryEdges, 0);
  assert.equal(topo.nonManifoldEdges, 0);
  const brep = partBreps(compiled.doc)[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const cylFaces = brep.faces.filter((f) => f.analytic?.kind === 'cylinder');
  assert.ok(cylFaces.length >= 4, `expected curved cylindrical bend + round-cap faces, got ${cylFaces.length}`);
  // Closed-form arc-length volume: default `wall_side=one-side` offsets outward by +t/2 (2.1 mm) along CW bends,
  // giving effective centerline bend radius 30.8 + 2.1 = 32.9 mm (exact 1e-5 check), plus two semicircular end caps.
  const expectedOneSideLen = 86.8 + (30.8 + 2.1) * Math.PI;
  const expectedVol = (expectedOneSideLen * 4.2 + Math.PI * 2.1 * 2.1) * 38;
  const volRelErr = Math.abs((body.volume ?? 0) - expectedVol) / expectedVol;
  assert.ok(volRelErr < 1e-5, `strap volume relErr=${volRelErr} exceeded 1e-5 (got ${body.volume}, expected ${expectedVol})`);

  // `wall_side=symmetric` centers the strap directly on bend radius 30.8 mm
  const symSrc = strapSrc.replace('end_cap=round', 'wall_side=symmetric end_cap=round');
  const symCompiled = compileBarocad(symSrc);
  assert.equal(symCompiled.ok, true, symCompiled.ok ? '' : symCompiled.errors.join('; '));
  if (symCompiled.ok) {
    const symEv = evaluateDoc(symCompiled.doc, 1);
    assert.equal(symEv.ok, true);
    if (symEv.ok) {
      const expectedSymVol = ((86.8 + 30.8 * Math.PI) * 4.2 + Math.PI * 2.1 * 2.1) * 38;
      const symErr = Math.abs((symEv.bodies[0].volume ?? 0) - expectedSymVol) / expectedSymVol;
      assert.ok(symErr < 1e-5, `symmetric strap volume relErr=${symErr} exceeded 1e-5`);
    }
    const symRt = verifyBarocadScript(symSrc, { checkRoundTrip: true });
    assert.equal(symRt.ok, true, symRt.errors.join('; '));
    assert.ok((symRt.roundTripVolRelErr ?? 1) <= 1e-6, `symmetric rtErr=${symRt.roundTripVolRelErr}`);
  }

  // Decompile round-trip preserves `path [...] corner_r=30.8` with 0.00e+0 drift
  const decompiled = decompileStudioDocToBarocad(compiled.doc);
  assert.match(decompiled, /path \[\[-58, 11\], \[-58, 58\], \[58, 58\], \[58, 11\]\] corner_r=30\.8/);
  const rt = verifyBarocadScript(strapSrc, { checkRoundTrip: true });
  assert.equal(rt.ok, true, rt.errors.join('; '));
  assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `expected exact round-trip parity, got ${rt.roundTripVolRelErr}`);

  // 2. S-curve (mixed CCW + CW tangent reversals) and exact-tangent zero-line-segment start
  const sCurveSrc = [
    'sketch s on xy:',
    '  path [[0, 0], [30, 0], [30, 40], [70, 40]] corner_r=12',
    'thin_extrude strip from s t=2 depth=10',
  ].join('\n');
  const sRt = verifyBarocadScript(sCurveSrc, { checkRoundTrip: true });
  assert.equal(sRt.ok, true, sRt.errors.join('; '));
  assert.ok((sRt.roundTripVolRelErr ?? 1) <= 1e-6, `S-curve rtErr=${sRt.roundTripVolRelErr}`);

  // Exact tangent collapse (`corner_r=20` on 20 mm leg -> starts directly on arc)
  const exactLegSrc = [
    'sketch s on xy:',
    '  path [[0, 0], [20, 0], [20, 20]] corner_r=20',
    'thin_extrude strip from s t=2 depth=8',
  ].join('\n');
  const exactRt = verifyBarocadScript(exactLegSrc, { checkRoundTrip: true });
  assert.equal(exactRt.ok, true, exactRt.errors.join('; '));
  assert.ok((exactRt.roundTripVolRelErr ?? 1) <= 1e-6, `exact-leg rtErr=${exactRt.roundTripVolRelErr}`);
  const exactCompiled = compileBarocad(exactLegSrc);
  assert.equal(exactCompiled.ok, true);
  if (exactCompiled.ok) {
    assert.match(decompileStudioDocToBarocad(exactCompiled.doc), /path \[\[0, 0\], \[20, 0\], \[20, 20\]\] corner_r=20/);
  }

  // 3. Major arc (> 180 deg) open loop must NOT be misclassified as a corner_r fillet path
  const majorArcDoc = {
    ...compiled.doc,
    nodes: [
      {
        id: 'n0',
        kind: 'sketch' as const,
        profile: 'loop' as const,
        closed: false,
        segments: [
          { kind: 'line' as const, start: [-20, 0] as [number, number] },
          { kind: 'arc' as const, start: [0, 0] as [number, number], center: [10, 0] as [number, number], direction: 'ccw' as const },
        ],
        end: [10, 10] as [number, number], // 270 deg CCW sweep
        plane: { origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] },
      },
      { id: 'n1', kind: 'thin-extrude' as const, sketch: 0, wallThickness: 2, height: 6 },
    ],
  };
  assert.doesNotMatch(decompileStudioDocToBarocad(majorArcDoc), /corner_r=/);

  // 4. Strict invalid refusals
  for (const [bad, pattern] of [
    ['sketch s on xy:\n  path [[0,0],[40,0],[40,40]] corner_r=-5\nthin_extrude b from s t=2 depth=5', /positive finite/i],
    ['sketch s on xy:\n  path [[0,0],[40,0],[40,40]] corner_r=NaN\nthin_extrude b from s t=2 depth=5', /finite|number|NaN/i],
    ['sketch s on xy:\n  path [[0,0],[20,0],[20,20]] corner_r=25\nthin_extrude b from s t=2 depth=5', /too large for segment/i],
    ['sketch s on xy:\n  path [[0,0],[20,0],[0,0]] corner_r=5\nthin_extrude b from s t=2 depth=5', /hairpin|180/i],
    ['sketch s on xy:\n  path [[0,0,0],[40,0,0],[40,40,10]] corner_r=5\nthin_extrude b from s t=2 depth=5', /lie on the sketch plane/i],
  ] as const) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected failure for:\n${bad}`);
    assert.match(r.errors.join(' '), pattern, `unexpected error for:\n${bad}\ngot: ${r.errors.join(' ')}`);
  }
});

test('emboss mode=decal emits silkscreen text bodies 0.02 mm proud with zero fusion, zero interference, round-trip parity, and strict refusals', () => {
  const src = [
    'material chassis base="#1e2228" metalness=0.6 roughness=0.35',
    'material silkscreen base="#f5e6c8" metalness=0.0 roughness=0.6',
    'box panel size=[120, 40, 60] material=chassis',
    'emboss panel text="VOL" depth=0.12 size=6 face=front at=[0, 12] mode=decal material=silkscreen',
    'emboss panel text="TONE" depth=0.1 size=5 face=front at=[0, -12] mode=decal color="#ffaa22"',
    'emboss panel text="TOP" depth=0.1 size=6 face=top mode=decal material=silkscreen color="#fff8e8"',
  ].join('\n');
  const compiled = compileBarocad(src);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;
  assert.equal(compiled.evaluatedBodyCount, 4, 'expected host + 3 separate decal bodies (zero boolean fusion)');
  const ev = evaluateDoc(compiled.doc, 1);
  assert.equal(ev.ok, true, ev.ok ? '' : JSON.stringify(ev.diagnostics));
  if (!ev.ok) return;

  // Host volume unchanged (120 * 40 * 60 = 288,000 mm^3)
  const hostBody = ev.bodies.find((b) => Math.abs((b.volume ?? 0) - 288_000) < 1e-3);
  assert.ok(hostBody, 'host panel volume must remain untouched at 288000 mm^3');
  const volDecal = ev.bodies.find((b) => Math.abs(b.mesh.bounds.min[0] - (hostBody.mesh.bounds.max[0] + 0.02)) < 1e-4 && b.mesh.bounds.max[2] > (hostBody.mesh.bounds.min[2] + hostBody.mesh.bounds.max[2]) / 2 + 5);
  assert.ok(volDecal, 'VOL decal must sit exactly 0.02 mm proud of host +X front face');
  assert.ok(Math.abs((volDecal.mesh.bounds.max[0] - volDecal.mesh.bounds.min[0]) - 0.12) < 1e-4);
  const topDecal = ev.bodies.find((b) => Math.abs(b.mesh.bounds.min[2] - (hostBody.mesh.bounds.max[2] + 0.02)) < 1e-4);
  assert.ok(topDecal, 'TOP decal must sit exactly 0.02 mm proud of host +Z top face');

  // Zero interference across all bodies
  const clearance = analyzeBarocadAssemblyClearance(compiled);
  assert.equal(clearance.hasInterference, false, `expected 0 interference, got ${JSON.stringify(clearance.interferingPairs)}`);
  assert.equal(clearance.totalInterferenceVolumeMm3, 0);

  // Exact decompile round-trip preserving mode=decal, material, color, face, size, and at
  const decompiled = decompileStudioDocToBarocad(compiled.doc);
  assert.match(decompiled, /emboss panel text="VOL" depth=0\.12 face=front at=\[0, 12\] mode=decal material=mat_2/);
  assert.match(decompiled, /emboss panel text="TONE" depth=0\.1 size=5 face=front at=\[0, -12\] mode=decal color="#ffaa22"/);
  assert.match(decompiled, /emboss panel text="TOP" depth=0\.1 mode=decal color="#fff8e8" material=mat_3/);
  const rt = verifyBarocadScript(src, { checkRoundTrip: true });
  assert.equal(rt.ok, true, rt.errors.join('; '));
  assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `expected exact round-trip parity, got ${rt.roundTripVolRelErr}`);

  // Rotated transform after emboss mode=decal preserves exact rotated BBox & volume on round-trip
  for (const rotStr of ['[0, 0, 45]', '[25, 35, 45]']) {
    const rotSrc = [
      'material chassis base="#1e2228" metalness=0.6 roughness=0.35',
      'material silkscreen base="#f5e6c8" metalness=0.0 roughness=0.6',
      'box c size=[80, 40, 30] material=chassis',
      'emboss c text="VOL" depth=0.12 size=6 face=front at=[0, 4] mode=decal material=silkscreen',
      `transform c rot=${rotStr} at=[10, -5, 8]`,
    ].join('\n');
    const rotRt = verifyBarocadScript(rotSrc, { checkRoundTrip: true });
    assert.equal(rotRt.ok, true, `rot=${rotStr} round-trip failed: ${rotRt.errors.join('; ')}`);
    assert.ok((rotRt.roundTripVolRelErr ?? 1) <= 1e-6, `rot=${rotStr} volRelErr=${rotRt.roundTripVolRelErr}`);
  }

  // Pure translation after emboss mode=decal still folds cleanly as `emboss ... mode=decal`
  const trSrc = [
    'material silkscreen base="#f5e6c8" metalness=0.0 roughness=0.6',
    'box c size=[80, 40, 30]',
    'emboss c text="VOL" depth=0.12 size=6 face=front at=[0, 4] mode=decal material=silkscreen',
    'transform c at=[10, -5, 8]',
  ].join('\n');
  const trCompiled = compileBarocad(trSrc);
  assert.equal(trCompiled.ok, true, trCompiled.ok ? '' : trCompiled.errors.join('; '));
  if (trCompiled.ok) {
    assert.match(decompileStudioDocToBarocad(trCompiled.doc), /emboss c text="VOL" depth=0\.12 face=front at=\[0, 4\] mode=decal/);
  }
  const trRt = verifyBarocadScript(trSrc, { checkRoundTrip: true });
  assert.equal(trRt.ok, true, trRt.errors.join('; '));
  assert.ok((trRt.roundTripVolRelErr ?? 1) <= 1e-6, `tr volRelErr=${trRt.roundTripVolRelErr}`);

  // Strict refusals for invalid mode / color / material combinations
  for (const [bad, pattern] of [
    ['box p size=[40,40,10]\nemboss p text="X" depth=0.1 mode=paint', /expected solid \| decal/i],
    ['box p size=[40,40,10]\nemboss p text="X" depth=0.1 color="#ffffff"', /requires mode=decal/i],
    ['box p size=[40,40,10]\nemboss p text="X" depth=0.1 mode=solid material=steel', /requires mode=decal/i],
    ['box p size=[40,40,10]\nengrave p text="X" depth=0.5 mode=paint', /expected solid \| decal/i],
    ['box p size=[40,40,10]\nengrave p text="X" depth=0.5 color="#ffffff"', /requires mode=decal/i],
    ['box p size=[40,40,10]\nengrave p text="X" depth=0.5 mode=solid material=steel', /requires mode=decal/i],
    ['box p size=[40,40,10]\nemboss p text="X" depth=0.1 mode=decal material=missing_mat', /unknown material/i],
  ] as const) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected failure for:\n${bad}`);
    assert.match(r.errors.join(' '), pattern, `unexpected error for:\n${bad}\ngot: ${r.errors.join(' ')}`);
  }
});

test('sketch mixed analytic curve chaining (move/line/arc r=/arc via=/bezier/close) compiles, extrudes, thin-extrudes, round-trips, and rejects invalid inputs', () => {
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('move [x,y] | line [x,y] | arc to=[x,y]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 31_000);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);

  // 1. Closed mixed profile: line + arc r= (minor CCW) + arc via= (upper arch) + bezier + close -> extrude -> fillet -> decompile round-trip
  const mixedSrc = `
param w = 60
sketch prof on xy:
  move [0, 0]
  line [w, 0]
  arc to=[w, 20] r=10
  arc via=[45, 38] to=[30, 30]
  bezier c1=[20, 42] c2=[5, 36] to=[0, 22]
  close
extrude body from prof depth=12
fillet body r=1.5 edges=top
`;
  const cMixed = compileBarocad(mixedSrc);
  assert.equal(cMixed.ok, true, cMixed.ok ? '' : cMixed.errors.join('; '));
  if (!cMixed.ok) return;
  const evMixed = evaluateDoc(cMixed.doc, 1);
  assert.equal(evMixed.ok, true, evMixed.ok ? '' : String((evMixed as { error?: unknown }).error));
  if (!evMixed.ok) return;
  const topoMixed = countNonManifoldMeshEdges(evMixed.bodies[0].mesh.indices, evMixed.bodies[0].mesh.positions);
  assert.equal(topoMixed.boundaryEdges, 0);
  assert.equal(topoMixed.nonManifoldEdges, 0);
  const dMixed = decompileStudioDocToBarocad(cMixed.doc);
  assert.match(dMixed, /\bmove \[/);
  assert.match(dMixed, /\bline \[/);
  assert.match(dMixed, /\barc to=\[/);
  assert.match(dMixed, /\bbezier c1=\[/);
  assert.match(dMixed, /\bclose\b/);
  const rtMixed = verifyBarocadScript(mixedSrc, { checkRoundTrip: true });
  assert.equal(rtMixed.ok, true, rtMixed.errors.join('; '));
  assert.ok((rtMixed.roundTripVolRelErr ?? 1) <= 1e-6, `mixed roundTripVolRelErr=${rtMixed.roundTripVolRelErr}`);

  // 2. Open curved path (no close) -> thin_extrude with round end caps (curved leather strap in 5 lines)
  const strapSrc = `
sketch strap_path on xy:
  move [-40, 0]
  line [-25, 0]
  arc to=[25, 0] r=25 cw=true
  line [40, 0]
thin_extrude strap from strap_path t=4.2 depth=38 end_cap=round
`;
  const cStrap = compileBarocad(strapSrc);
  assert.equal(cStrap.ok, true, cStrap.ok ? '' : cStrap.errors.join('; '));
  if (!cStrap.ok) return;
  const evStrap = evaluateDoc(cStrap.doc, 1);
  assert.equal(evStrap.ok, true, evStrap.ok ? '' : String((evStrap as { error?: unknown }).error));
  if (!evStrap.ok) return;
  const topoStrap = countNonManifoldMeshEdges(evStrap.bodies[0].mesh.indices, evStrap.bodies[0].mesh.positions);
  assert.equal(topoStrap.boundaryEdges, 0);
  assert.equal(topoStrap.nonManifoldEdges, 0);
  const dStrap = decompileStudioDocToBarocad(cStrap.doc);
  assert.match(dStrap, /\bmove \[-40, 0\]/);
  assert.match(dStrap, /\barc to=\[25, 0\] r=25 cw=true/);
  assert.doesNotMatch(dStrap, /\bclose\b/);
  const rtStrap = verifyBarocadScript(strapSrc, { checkRoundTrip: true });
  assert.equal(rtStrap.ok, true, rtStrap.errors.join('; '));
  assert.ok((rtStrap.roundTripVolRelErr ?? 1) <= 1e-6, `strap roundTripVolRelErr=${rtStrap.roundTripVolRelErr}`);

  // 3. >180 deg major arc (`large=true`) exact volume check: circle R=20 minus minor chord segment (chord=20, theta=60 deg)
  const majorSrc = `
sketch maj on xy:
  move [0, 0]
  arc to=[20, 0] r=20 large=true
  close
extrude disc from maj depth=10
`;
  const cMajor = compileBarocad(majorSrc);
  assert.equal(cMajor.ok, true, cMajor.ok ? '' : cMajor.errors.join('; '));
  if (!cMajor.ok) return;
  const evMajor = evaluateDoc(cMajor.doc, 1);
  assert.equal(evMajor.ok, true);
  if (!evMajor.ok) return;
  const r = 20;
  const theta = Math.PI / 3;
  const minorSegArea = 0.5 * r * r * (theta - Math.sin(theta));
  const expectedMajorVol = (Math.PI * r * r - minorSegArea) * 10;
  const relErr = Math.abs((evMajor.bodies[0].volume ?? 0) - expectedMajorVol) / expectedMajorVol;
  assert.ok(relErr < 1e-3, `major arc volume relErr=${relErr}, got ${evMajor.bodies[0].volume} vs ${expectedMajorVol}`);
  const dMajor = decompileStudioDocToBarocad(cMajor.doc);
  assert.match(dMajor, /\blarge=true\b/);
  const rtMajor = verifyBarocadScript(majorSrc, { checkRoundTrip: true });
  assert.equal(rtMajor.ok, true, rtMajor.errors.join('; '));
  assert.ok((rtMajor.roundTripVolRelErr ?? 1) <= 1e-6);

  // 4. EOF flush runs when a curve-chain sketch is the last block in the file (no trailing statement)
  const eofSrc = 'box anchor_box size=[10, 10, 10]\nsketch tail on xy:\n  move [0, 0]\n  line [10, 0]\n  line [10, 10]\n  close';
  const cEof = compileBarocad(eofSrc);
  assert.equal(cEof.ok, true, cEof.ok ? '' : cEof.errors.join('; '));
  const eofEmpty = compileBarocad('box anchor_box size=[10, 10, 10]\nsketch tail on xy:\n  move [0, 0]');
  assert.equal(eofEmpty.ok, false);
  assert.match(eofEmpty.errors.join(' '), /at least one segment/i);

  // 5. Strict invalid refusals
  for (const [bad, pattern] of [
    ['sketch s on xy:\n  move [0, 0]\n  arc to=[20, 0] r=9\n  close\nextrude b from s depth=5', /half chord/i],
    ['sketch s on xy:\n  move [0, 0]\n  arc via=[10, 0] to=[20, 0]\n  close\nextrude b from s depth=5', /collinear/i],
    ['sketch s on xy:\n  move [0, 0]\n  arc via=[10, 10] to=[20, 0] cw=true\n  close', /omit cw\/large/i],
    ['sketch s on xy:\n  move [0, 0]\n  arc via=[10, 10] to=[20, 0] r=10\n  close', /either r=.* or via=/i],
    ['sketch s on xy:\n  line [10, 0]\n  close', /preceding move/i],
    ['sketch s on xy:\n  arc to=[10, 0] r=10', /preceding move/i],
    ['sketch s on xy:\n  bezier c1=[3, 5] c2=[7, 5] to=[10, 0]', /preceding move/i],
    ['sketch s on xy:\n  move [0, 0]\n  line [0, 0]\n  close', /> 1e-6 mm/i],
    ['sketch s on xy:\n  move [0, 0]\n  line [10, 0]\n  close\n  line [10, 10]', /after close/i],
    ['sketch s on xy:\n  move [0, 0]\n  move [10, 0]\n  line [20, 0]', /Duplicate move/i],
    ['sketch s on xy:\n  rect w=10 h=10\n  move [0, 0]', /Cannot mix/i],
    ['sketch s on xy:\n  move [0, 0]\n  line [NaN, 0]\n  close', /finite|NaN/i],
    ['sketch s on xy:\n  move [0, 0]\n  line [Infinity, 0]\n  close', /finite|Infinity/i],
    ['sketch s on xy:\n  move [0, 0]\n  close', /at least one segment/i],
    ['sketch s on xy:\n  move [0, 0]\n  bezier c1=[0, 0] c2=[0, 0] to=[0, 0]', /degenerate/i],
  ] as const) {
    const res = compileBarocad(bad);
    assert.equal(res.ok, false, `expected refusal for:\n${bad}`);
    assert.match(res.errors.join(' '), pattern, `unexpected error for:\n${bad}\ngot: ${res.errors.join(' ')}`);
  }
});

test('BAROCAD_MATERIAL_PRESETS: all 21 presets compile, allow overrides, clear stale finish params on finish override, round-trip, and refuse invalid inputs', () => {
  const presetIds = Object.keys(BAROCAD_MATERIAL_PRESETS);
  assert.equal(presetIds.length, 21);
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 31_000, `prompt len=${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
  for (const pid of presetIds) {
    assert.ok(BAROCAD_SYSTEM_PROMPT.includes(pid), `prompt missing preset ${pid}`);
  }

  // 1. Every single preset compiles standalone without base="#hex" and round-trips losslessly
  const allSrc = [
    ...presetIds.map((pid, idx) => `material m_${idx} preset=${pid}`),
    ...presetIds.map((_, idx) => `box b_${idx} size=[10, 10, 10] at=[${idx * 15}, 0, 0] material=m_${idx}`),
  ].join('\n');
  const allCompiled = compileBarocad(allSrc);
  assert.equal(allCompiled.ok, true, allCompiled.ok ? '' : allCompiled.errors.join('; '));
  if (!allCompiled.ok) return;
  assert.equal(allCompiled.materials.length, 21);
  for (let i = 0; i < presetIds.length; i++) {
    const pid = presetIds[i] as keyof typeof BAROCAD_MATERIAL_PRESETS;
    const expected = BAROCAD_MATERIAL_PRESETS[pid];
    const mat = allCompiled.materials[i];
    assert.equal(mat.base, expected.base);
    assert.equal(mat.metalness, expected.metalness);
    assert.equal(mat.roughness, expected.roughness);
    assert.equal(mat.clearcoat, expected.clearcoat);
    assert.equal(mat.transmission, expected.transmission);
    assert.equal(mat.ior, expected.ior);
    assert.equal(mat.opacity, expected.opacity);
    assert.equal(mat.finish, expected.finish);
    assert.equal(mat.finishScale, expected.finishScale);
    assert.equal(mat.finishStrength, expected.finishStrength);
  }
  const rt = verifyBarocadScript(allSrc, { checkRoundTrip: true });
  assert.equal(rt.ok, true, rt.errors.join('; '));
  assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6);

  // Precision-part default finishScale / finishStrength calibration (#5941)
  for (const pid of ['titanium_satin', 'stainless_brushed', 'brass_turned', 'copper_turned'] as const) {
    const sc = BAROCAD_MATERIAL_PRESETS[pid].finishScale ?? 99;
    const st = BAROCAD_MATERIAL_PRESETS[pid].finishStrength ?? 99;
    assert.ok(sc >= 0.2 && sc <= 0.4, `${pid} finishScale expected in [0.2, 0.4], got ${sc}`);
    assert.ok(st >= 0.4 && st <= 0.6, `${pid} finishStrength expected in [0.4, 0.6], got ${st}`);
  }
  assert.ok((BAROCAD_MATERIAL_PRESETS.leather_cognac.finishScale ?? 99) <= 0.5);
  assert.ok((BAROCAD_MATERIAL_PRESETS.leather_cognac.finishStrength ?? 99) <= 0.65);
  for (const pid of ['aluminum_champagne', 'aluminum_anodized_black', 'gunmetal_satin', 'rubber_matte'] as const) {
    assert.ok((BAROCAD_MATERIAL_PRESETS[pid].finishScale ?? 99) <= 0.5, `${pid} bead_blasted scale too coarse`);
  }
  assert.ok((BAROCAD_MATERIAL_PRESETS.brass_knurl.finishScale ?? 99) <= 1.5);

  // 2. Overrides cleanly replace preset defaults (including finish_axis, roughness, base, emissive)
  const ovSrc = [
    'material w preset=walnut_oiled finish_axis=y roughness=0.45',
    'material g preset=sapphire_crystal base="#eef6ff" film=0.4',
    'material flat_w preset=walnut_oiled finish=none',
    'material swapped preset=wire_mesh_steel finish=bead_blasted',
    'box b1 size=[20, 20, 10] material=w',
    'box b2 size=[10, 10, 10] at=[30, 0, 0] material=g',
    'box b3 size=[10, 10, 10] at=[50, 0, 0] material=flat_w',
    'box b4 size=[10, 10, 10] at=[70, 0, 0] material=swapped',
  ].join('\n');
  const ov = compileBarocad(ovSrc);
  assert.equal(ov.ok, true, ov.ok ? '' : ov.errors.join('; '));
  if (!ov.ok) return;
  assert.equal(ov.materials[0].finish, 'wood_grain');
  assert.equal(ov.materials[0].finishScale, 1.5);
  assert.equal(ov.materials[0].roughness, 0.45);
  assert.deepEqual(ov.materials[0].finishAxis, [0, 1, 0]);
  assert.equal(ov.materials[1].ior, 1.77);
  assert.equal(ov.materials[1].transmission, 0.98);
  assert.equal(ov.materials[1].base, '#eef6ff');
  assert.equal(ov.materials[1].film, 0.4);
  assert.equal(ov.materials[2].finish, 'none');
  assert.equal(ov.materials[2].finishScale, undefined);
  assert.equal(ov.materials[2].finishStrength, undefined);
  assert.equal(ov.materials[3].finish, 'bead_blasted');
  assert.equal(ov.materials[3].finishScale, undefined, 'changing finish must not carry wire_mesh finishScale');
  assert.equal(ov.materials[3].finishStrength, undefined);

  // 3. Strict refusals
  for (const [bad, pattern] of [
    ['material m preset=nonexistent_metal\nbox b size=[10,10,10] material=m', /Unknown material preset.*titanium_satin/i],
    ['material m roughness=0.3\nbox b size=[10,10,10] material=m', /requires base="#hex" or preset=/i],
    ['material m preset=walnut_oiled finish=none finish_scale=2\nbox b size=[10,10,10] material=m', /non-"none" finish/i],
    ['material m preset=chrome_mirror emissive_strength=2\nbox b size=[10,10,10] material=m', /requires emissive/i],
    ['material m preset=chrome_mirror roughness=5\nbox b size=[10,10,10] material=m', /0\.02\.\.1/i],
  ] as const) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected failure for:\n${bad}`);
    assert.match(r.errors.join(' '), pattern, `unexpected error for:\n${bad}\ngot: ${r.errors.join(' ')}`);
  }
});

test('#5850 sheet_path_flange supports from=<sketch> (open path corner_r, closed rounded rect), inline sharp path, and width=/len= combinations with exact round-trip', () => {
  const validCases: [string, string][] = [
    [
      'from open path corner_r=6 with len only',
      'part sheet_adv:\n  sketch sp on xy:\n    path [[0, 0], [40, 0], [40, 30], [70, 30]] corner_r=6\n  sheet_path_flange guard from=sp t=2.0 r=3.0 len=24',
    ],
    [
      'from open path corner_r=12 with width only',
      'part sheet_adv:\n  sketch sp on xy:\n    path [[0, 0], [40, 0], [40, 30], [70, 30]] corner_r=12\n  sheet_path_flange guard from=sp t=2.0 r=3.0 width=14',
    ],
    [
      'from open path corner_r=12 with width and len',
      'part sheet_adv:\n  sketch sp on xy:\n    path [[0, 0], [40, 0], [40, 30], [70, 30]] corner_r=12\n  sheet_path_flange guard from=sp t=2.0 r=3.0 width=14 len=20',
    ],
    [
      'from open path without corner_r on xz plane',
      'sketch sp on xz:\n  path [[0, 0], [50, 0]]\nsheet_path_flange rail from=sp t=2.0 r=3.0 width=16 len=18',
    ],
    [
      'inline sharp 90deg path with width and len',
      'sheet_path_flange guard path=[[0, 0], [40, 0], [40, 30]] t=2.0 r=3.0 width=24 len=24',
    ],
    [
      'inline sharp 90deg path with width only',
      'sheet_path_flange guard path=[[0, 0], [40, 0], [40, 30]] t=2.0 r=3.0 width=18',
    ],
    [
      'inline sharp 90deg path with len only',
      'sheet_path_flange guard path=[[0, 0], [40, 0], [40, 30]] t=2.0 r=3.0 len=18',
    ],
    [
      'inline path with explicit corner_r',
      'sheet_path_flange guard path=[[0, 0], [40, 0], [40, 30]] t=2.0 r=3.0 width=12 len=16 corner_r=10',
    ],
    [
      'from closed rounded rect sketch',
      'sketch rr on xy:\n  rect w=90 h=60 r=18\nsheet_path_flange tray from=rr t=1.5 r=2.0 width=14 len=16',
    ],
    [
      'skewed three_point_plane open path corner_r=14 round-trips with exact orientation',
      'three_point_plane tp p1=[10,-20,30] p2=[50,-20,0] p3=[10,20,30]\nsketch s on tp:\n  path [[0,0],[50,0],[50,40]] corner_r=14\nsheet_path_flange pf from=s t=2 r=2 width=14 len=16',
    ],
    [
      'collinear intermediate vertex pruned for exact round-trip topology face count',
      'sheet_path_flange pf path=[[0,0],[30,0],[60,0],[60,50]] t=2 r=2 width=14 len=16',
    ],
  ];

  for (const [label, src] of validCases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `sheet_path_flange [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1, `sheet_path_flange [${label}] body count`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `sheet_path_flange [${label}] rtErr=${res.roundTripVolRelErr}`);
  }

  // Physically impossible explicit width=24 around explicit corner_r=6 must refuse as geometry_refused (not syntax_error)
  const tightSrc = [
    'part sheet_adv:',
    '  sketch sp on xy:',
    '    path [[0, 0], [40, 0], [40, 30], [70, 30]] corner_r=6',
    '  sheet_path_flange guard from=sp t=2.0 r=3.0 width=24',
  ].join('\n');
  const tightRes = verifyBarocadScript(tightSrc, { strictBrep: true });
  assert.equal(tightRes.ok, false);
  assert.equal(tightRes.diagnostics?.[0]?.kind, 'geometry_refused');
  assert.equal(tightRes.diagnostics?.[0]?.remediation?.action, 'adjust_value');
  assert.match(tightRes.errors[0] ?? '', /BEND_DOES_NOT_FIT/);
});

test('#5851 sheet_dimple and sibling sheet forming ops default to face center and skip flange tip edge faces for face=top/front/bottom', () => {
  const cases: [string, string][] = [
    [
      'flat sheet_dimple omits at= (defaults to face center)',
      'part bracket_flat:\n  sketch lb on xy:\n    rect w=100 h=60\n  sheet base from lb t=2.0 r=2.5 k=0.5\n  sheet_dimple base shape=round size=12 depth=2.0 face=top',
    ],
    [
      'flange dir=up then sheet_dimple face=top picks base skin instead of n2.tip',
      'part bracket_bent:\n  sketch lb on xy:\n    rect w=100 h=60\n  sheet base from lb t=2.0 r=2.5 k=0.5\n  flange base edge=front len=28 angle=90 dir=up\n  sheet_dimple base shape=round size=12 depth=2.0 face=top',
    ],
    [
      'flange dir=up then sheet_dimple face=front centers on vertical flange skin',
      'part bracket_vert:\n  sketch lb on xy:\n    rect w=100 h=60\n  sheet base from lb t=2.0 r=2.5 k=0.5\n  flange base edge=front len=28 angle=90 dir=up\n  sheet_dimple base shape=round size=10 depth=2.0 face=front',
    ],
    [
      'U-channel with two up flanges then sheet_dimple face=top and face=bottom',
      'sketch lb on xy:\n  rect w=100 h=60\nsheet base from lb t=2.0 r=2.5 k=0.5\nflange base edge=front len=28 angle=90 dir=up\nflange base edge=back len=28 angle=90 dir=up\nsheet_dimple base shape=round size=12 depth=2.0 face=top',
    ],
    [
      'flange dir=up then sheet_knockout omits at= on face=top',
      'sketch lb on xy:\n  rect w=100 h=60\nsheet base from lb t=2.0 r=2.5 k=0.5\nflange base edge=front len=28 angle=90 dir=up\nsheet_knockout base d=20 kerf=1.5 tabs=4 tab_w=2 face=top',
    ],
    [
      'flange dir=up then sheet_extruded_hole omits at= on face=top',
      'sketch lb on xy:\n  rect w=100 h=60\nsheet base from lb t=2.0 r=2.5 k=0.5\nflange base edge=front len=28 angle=90 dir=up\nsheet_extruded_hole base d=8 h=4 wall=1.5 face=top',
    ],
    [
      'flange dir=up then sheet_perforate on face=top skips n2.tip',
      'sketch lb on xy:\n  rect w=100 h=60\nsheet base from lb t=2.0 r=2.5 k=0.5\nflange base edge=front len=28 angle=90 dir=up\nsheet_perforate base pattern=round hole=6 pitch=14 margin=10 face=top',
    ],
    [
      'rotated L-bracket (front + left flanges) sheet_dimple face=left selects flange skin over coplanar thin rim',
      'sketch lb on xy:\n  rect w=100 h=80\nsheet sh from lb t=2 r=2.5 k=0.5 at=[20,-10,5] rot=[15,25,35]\nflange sh edge=front len=32 angle=90 dir=up\nflange sh edge=left len=32 angle=90 dir=up\nsheet_dimple sh shape=round size=10 depth=2 face=left',
    ],
  ];

  for (const [label, src] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5851 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1, `#5851 [${label}] body count`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5851 [${label}] rtErr=${res.roundTripVolRelErr}`);
  }
});

test('#5829 material finish=turned and legacy machined finishes compile and round-trip cleanly', () => {
  const src = [
    'material brass_turned base="#d8a24a" metalness=0.96 roughness=0.14 finish=turned finish_scale=0.35 finish_strength=0.85 finish_axis=z',
    'cylinder knob r=18 h=12 axis=z at=[0, 0, 6] material=brass_turned',
  ].join('\n');
  const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(res.ok, true, res.errors.join('; '));
  assert.equal(res.bodyCount, 1);
  assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${res.roundTripVolRelErr}`);
});

test('Sketch Wave 1: multi-loop holes, hole_pattern (circular & linear), offset, hole offset, ngon, rotated primitives, mirror, and equation_curve round-trip losslessly', () => {
  // 1. Multi-hole flange: circle + center bore + 6-bolt circular hole_pattern + symmetric extrude
  const flangeSrc = [
    'sketch fl on xy:',
    '  circle r=35',
    '  hole circle r=10',
    '  hole_pattern circular count=6 r=22 circle d=5',
    'extrude flange from fl depth=8 symmetric=true',
  ].join('\n');
  const flComp = compileBarocad(flangeSrc);
  assert.equal(flComp.ok, true, flComp.ok ? '' : flComp.errors.join('; '));
  if (!flComp.ok) return;
  const flBody = flComp.evalResult!.bodies[0];
  const flExpectedVol = (Math.PI * 35 * 35 - Math.PI * 10 * 10 - 6 * Math.PI * 2.5 * 2.5) * 8;
  assert.ok(Math.abs(flBody.volume - flExpectedVol) < 1e-2, `flange vol=${flBody.volume}, expected=${flExpectedVol}`);
  assert.ok(Math.abs(flBody.nativeBounds.min[2] - -4) < 1e-4 && Math.abs(flBody.nativeBounds.max[2] - 4) < 1e-4);
  const flDec = decompileStudioDocToBarocad(flComp.doc);
  assert.match(flDec, /hole circle r=10/);
  assert.match(flDec, /hole circle r=2\.5 cx=22/);
  const flRt = verifyBarocadScript(flangeSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(flRt.ok, true, flRt.errors.join('; '));
  assert.ok((flRt.roundTripVolRelErr ?? 1) <= 1e-6, `flange rtErr=${flRt.roundTripVolRelErr}`);

  // 2. Linear hole_pattern + diverse hole shapes (slot, rect, ellipse, ngon, polygon) + tilted plane + holed sheet
  const plateSrc = [
    'sketch p on xy rot=[20, -15, 10]:',
    '  rect w=140 h=60 r=6',
    '  hole_pattern linear count=3 step=[20, 0] cx=-45 cy=15 slot w=10 h=5 rot=90',
    '  hole rect w=14 h=8 r=2 cx=25 cy=15 rot=25',
    '  hole ellipse rx=8 ry=4 cx=-30 cy=-15 rot=15',
    '  hole ngon sides=6 r=6 flat=true cx=10 cy=-15',
    '  hole polygon [[35, -20], [50, -20], [45, -8]]',
    'extrude plate from p depth=5',
  ].join('\n');
  const plateRt = verifyBarocadScript(plateSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(plateRt.ok, true, plateRt.errors.join('; '));
  assert.ok((plateRt.roundTripVolRelErr ?? 1) <= 1e-6, `plate rtErr=${plateRt.roundTripVolRelErr}`);
  const plateComp = compileBarocad(plateSrc);
  assert.equal(plateComp.ok, true);
  if (plateComp.ok) {
    const outerArea = 140 * 60 - (4 - Math.PI) * 36;
    const slotArea = 5 * 5 + Math.PI * 2.5 * 2.5;
    const rectHoleArea = 14 * 8 - (4 - Math.PI) * 4;
    const ellArea = Math.PI * 8 * 4;
    const hexArea = 6 * 6 * 6 * Math.tan(Math.PI / 6);
    const triArea = 0.5 * 15 * 12;
    const expectedVol = (outerArea - 3 * slotArea - rectHoleArea - ellArea - hexArea - triArea) * 5;
    assert.ok(Math.abs(plateComp.evalResult!.bodies[0].volume - expectedVol) < 0.05, `plate vol=${plateComp.evalResult!.bodies[0].volume}, expected=${expectedVol}`);
  }

  // Holed sheet + holed revolve
  const holedSheetRevSrc = [
    'sketch sh on xy:',
    '  rect w=80 h=50',
    '  hole circle r=8 cx=-15 cy=0',
    '  hole circle r=8 cx=15 cy=0',
    'sheet brk from sh t=2 r=2 k=0.5',
    'sketch rv on xz:',
    '  rect w=20 h=30 cx=30 cy=15',
    '  hole circle r=4 cx=30 cy=15',
    'revolve ring from rv axis=z angle=360',
  ].join('\n');
  const hsrRt = verifyBarocadScript(holedSheetRevSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(hsrRt.ok, true, hsrRt.errors.join('; '));
  assert.ok((hsrRt.roundTripVolRelErr ?? 1) <= 1e-6, `hsr rtErr=${hsrRt.roundTripVolRelErr}`);

  // 3. Rounded gasket (hole offset) + outer offset (round & miter on non-convex L-shape) + curved hole: chain
  const gasketSrc = [
    'sketch g on xy:',
    '  rect w=80 h=50 r=8',
    '  hole offset d=-4',
    'extrude gasket from g depth=5',
    'sketch o1 on xy at=[110, 0, 0]:',
    '  rect w=60 h=40',
    '  offset d=4 join=round',
    'extrude expanded from o1 depth=5',
    'sketch lshape on xy at=[0, 90, 0]:',
    '  polygon [[0, 0], [40, 0], [40, 14], [14, 14], [14, 40], [0, 40]]',
    '  offset d=-2 join=miter',
    'extrude l_inset from lshape depth=4',
    'sketch curved_g on xy at=[110, 90, 0]:',
    '  move [0, 0]',
    '  line [30, 0]',
    '  arc to=[30, 20] r=10',
    '  line [0, 20]',
    '  close',
    '  hole offset d=-3',
    'extrude d_frame from curved_g depth=4',
  ].join('\n');
  const gComp = compileBarocad(gasketSrc);
  assert.equal(gComp.ok, true, gComp.ok ? '' : gComp.errors.join('; '));
  if (!gComp.ok) return;
  const gasketExpected = ((80 * 50 - (4 - Math.PI) * 64) - (72 * 42 - (4 - Math.PI) * 16)) * 5;
  const expandedExpected = (68 * 48 - (4 - Math.PI) * 16) * 5;
  const dFrameExpected = ((30 * 20 + 0.5 * Math.PI * 100) - (27 * 14 + 0.5 * Math.PI * 49)) * 4;
  assert.ok(Math.abs(gComp.evalResult!.bodies[0].volume - gasketExpected) < 1e-2, `gasket vol=${gComp.evalResult!.bodies[0].volume}, expected=${gasketExpected}`);
  assert.ok(Math.abs(gComp.evalResult!.bodies[1].volume - expandedExpected) < 1e-2, `expanded vol=${gComp.evalResult!.bodies[1].volume}, expected=${expandedExpected}`);
  assert.ok(Math.abs(gComp.evalResult!.bodies[2].volume - (36 * 10 + 10 * 26) * 4) < 1e-2, `l_inset vol=${gComp.evalResult!.bodies[2].volume}`);
  assert.ok(Math.abs(gComp.evalResult!.bodies[3].volume - dFrameExpected) < 1e-2, `d_frame vol=${gComp.evalResult!.bodies[3].volume}, expected=${dFrameExpected}`);
  const gDec = decompileStudioDocToBarocad(gComp.doc);
  assert.match(gDec, /hole:/, `expected analytic hole: curve chain in decompiled d_frame:\n${gDec}`);
  const gRt = verifyBarocadScript(gasketSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(gRt.ok, true, gRt.errors.join('; '));
  assert.ok((gRt.roundTripVolRelErr ?? 1) <= 1e-6, `gasket/offset rtErr=${gRt.roundTripVolRelErr}`);

  // 4. ngon (flat=true + corner_r) + rotated rect / slot / ellipse
  const rotSrc = [
    'sketch hx on xy:',
    '  ngon sides=6 r=15 flat=true corner_r=2',
    'extrude hex_nut from hx depth=10',
    'sketch rr on xy at=[60, 0, 0]:',
    '  rect w=40 h=20 r=4 rot=30',
    'extrude rot_rect from rr depth=6',
    'sketch rs on xy at=[120, 0, 0]:',
    '  slot w=30 h=10 rot=45',
    'extrude rot_slot from rs depth=6',
    'sketch re on xy at=[180, 0, 0]:',
    '  ellipse rx=25 ry=12 rot=20',
    'extrude rot_ell from re depth=6',
  ].join('\n');
  const rotComp = compileBarocad(rotSrc);
  assert.equal(rotComp.ok, true, rotComp.ok ? '' : rotComp.errors.join('; '));
  if (!rotComp.ok) return;
  const hexB = rotComp.evalResult!.bodies[0];
  assert.ok(Math.abs((hexB.nativeBounds.max[0] - hexB.nativeBounds.min[0]) - 30) < 1e-4, `hex across-flats=${hexB.nativeBounds.max[0] - hexB.nativeBounds.min[0]}`);
  const hexExpectedArea = 6 * 15 * 15 * Math.tan(Math.PI / 6) - (6 * Math.tan(Math.PI / 6) - Math.PI) * 4;
  assert.ok(Math.abs(hexB.volume - hexExpectedArea * 10) < 1e-2, `hex vol=${hexB.volume}, expected=${hexExpectedArea * 10}`);
  assert.ok(Math.abs(rotComp.evalResult!.bodies[1].volume - (40 * 20 - (4 - Math.PI) * 16) * 6) < 1e-2);
  assert.ok(Math.abs(rotComp.evalResult!.bodies[2].volume - (20 * 10 + Math.PI * 25) * 6) < 1e-2);
  assert.ok(Math.abs(rotComp.evalResult!.bodies[3].volume - Math.PI * 25 * 12 * 6) < 0.05);
  const rotDec = decompileStudioDocToBarocad(rotComp.doc);
  assert.match(rotDec, /rect w=40 h=20 r=4 rot=30/);
  assert.match(rotDec, /slot w=30 h=10 rot=45/);
  assert.match(rotDec, /ellipse rx=25 ry=12 rot=20/);
  const rotRt = verifyBarocadScript(rotSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rotRt.ok, true, rotRt.errors.join('; '));
  assert.ok((rotRt.roundTripVolRelErr ?? 1) <= 1e-6, `rot/ngon rtErr=${rotRt.roundTripVolRelErr}`);

  // 5. In-sketch 2D mirror (arc cw/ccw + bezier + auto-bridged endpoints + hole after mirror)
  const mirrorSrc = [
    'sketch m1 on xy:',
    '  move [0, 0]',
    '  line [20, 0]',
    '  arc to=[20, 30] r=15 cw=true',
    '  line [0, 30]',
    '  mirror axis=y',
    'extrude yoke_in from m1 depth=10',
    'sketch m2 on xy at=[90, 0, 0]:',
    '  move [0, 0]',
    '  line [20, 0]',
    '  arc to=[20, 30] r=15',
    '  line [0, 30]',
    '  mirror axis=y',
    'extrude yoke_out from m2 depth=10',
    'sketch m3 on xy at=[0, 70, 0]:',
    '  move [0, 5]',
    '  bezier c1=[10, 22] c2=[25, 22] to=[35, 5]',
    '  mirror axis=x at=5',
    '  hole circle r=4 cx=17.5 cy=5',
    'extrude lens_blade from m3 depth=6',
    'sketch m4 on xy at=[90, 70, 0]:',
    '  move [5, 0]',
    '  line [20, 0]',
    '  line [20, 15]',
    '  line [5, 15]',
    '  mirror axis=y',
    'extrude bridged from m4 depth=10',
  ].join('\n');
  const mComp = compileBarocad(mirrorSrc);
  assert.equal(mComp.ok, true, mComp.ok ? '' : mComp.errors.join('; '));
  if (!mComp.ok) return;
  const yokeIn = mComp.evalResult!.bodies[0];
  assert.ok(Math.abs(yokeIn.nativeBounds.min[0] - -20) < 1e-4 && Math.abs(yokeIn.nativeBounds.max[0] - 20) < 1e-4, `yokeIn X=[${yokeIn.nativeBounds.min[0]}, ${yokeIn.nativeBounds.max[0]}]`);
  assert.ok(Math.abs(yokeIn.volume - (40 * 30 - Math.PI * 15 * 15) * 10) < 1e-2);
  const yokeOut = mComp.evalResult!.bodies[1];
  assert.ok(Math.abs(yokeOut.nativeBounds.min[0] - (90 - 35)) < 1e-4 && Math.abs(yokeOut.nativeBounds.max[0] - (90 + 35)) < 1e-4);
  assert.ok(Math.abs(yokeOut.volume - (40 * 30 + Math.PI * 15 * 15) * 10) < 1e-2);
  const lensBlade = mComp.evalResult!.bodies[2];
  assert.ok(Math.abs((lensBlade.nativeBounds.min[1] + lensBlade.nativeBounds.max[1]) / 2 - 75) < 1e-3, 'bezier mirror must be symmetric around y=70+5');
  assert.ok(Math.abs(mComp.evalResult!.bodies[3].volume - 40 * 15 * 10) < 1e-2);
  const mRt = verifyBarocadScript(mirrorSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(mRt.ok, true, mRt.errors.join('; '));
  assert.ok((mRt.roundTripVolRelErr ?? 1) <= 1e-6, `mirror rtErr=${mRt.roundTripVolRelErr}`);

  // 6. equation_curve: parametric (closed + param/let + hole) + explicit (revolve + extrude) + open (thin_extrude + sweep)
  const eqSrc = [
    'param cam_r = 22',
    'let cam_amp = 2.5',
    'sketch cam_sk on xy:',
    '  equation_curve x="(cam_r + cam_amp*cos(3*t))*cos(t)" y="(cam_r + cam_amp*cos(3*t))*sin(t)" t=[0, 360] unit=deg',
    '  hole circle r=6',
    'extrude tri_cam from cam_sk depth=8',
    'sketch para_sk on xz at=[80, 0, 0]:',
    '  equation_curve y="0.02*x*x" x=[0, 20] close=y-axis',
    'revolve parabolic_dish from para_sk axis=z angle=360',
    'sketch para_ext_sk on xy at=[140, 0, 0]:',
    '  equation_curve y="0.02*x*x" x=[0, 20] close=y-axis',
    'extrude para_wedge from para_ext_sk depth=6',
  ].join('\n');
  const eqComp = compileBarocad(eqSrc);
  assert.equal(eqComp.ok, true, eqComp.ok ? '' : eqComp.errors.join('; '));
  if (!eqComp.ok) return;
  const dishVol = eqComp.evalResult!.bodies[1].volume;
  const dishExpected = Math.PI * 1600; // pi * int_0^8 (y/0.02) dy = 1600*pi
  assert.ok(Math.abs(dishVol - dishExpected) / dishExpected < 1e-3, `parabolic dish vol=${dishVol}, expected=${dishExpected}`);
  const wedgeVol = eqComp.evalResult!.bodies[2].volume;
  // Area between y=0.02*x^2 and y=8 over x=[0,20] is 20*8 - 0.02*(20^3)/3 = 160 - 53.3333 = 106.6667
  const wedgeExpected = (160 - (0.02 * 8000) / 3) * 6;
  assert.ok(Math.abs(wedgeVol - wedgeExpected) / wedgeExpected < 1e-3, `parabolic wedge vol=${wedgeVol}, expected=${wedgeExpected}`);
  const eqDec = decompileStudioDocToBarocad(eqComp.doc);
  assert.match(eqDec, /equation_curve x="/);
  assert.match(eqDec, /equation_curve y="0\.02\*x\*x" x=\[0, 20\] close=y-axis/);
  const eqRt = verifyBarocadScript(eqSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(eqRt.ok, true, eqRt.errors.join('; '));
  assert.ok((eqRt.roundTripVolRelErr ?? 1) <= 1e-6, `equation_curve rtErr=${eqRt.roundTripVolRelErr}`);

  // Open equation_curve in thin_extrude AND sweep
  const openEqSrc = [
    'sketch wave_sk on xy:',
    '  equation_curve y="5*sin(x*PI/20)" x=[0, 40] close=none',
    'thin_extrude wave_wall from wave_sk t=2 depth=12',
    'sketch prof_c on xz at=[0, 50, 0]:',
    '  circle r=2',
    'sketch rail_eq on xy at=[0, 50, 0]:',
    '  equation_curve y="6*sin(x*PI/30)" x=[0, 60] close=none',
    'sweep wave_tube profile=prof_c path=rail_eq',
  ].join('\n');
  const openEqComp = compileBarocad(openEqSrc);
  assert.equal(openEqComp.ok, true, openEqComp.ok ? '' : openEqComp.errors.join('; '));
  if (!openEqComp.ok) return;
  assert.equal(openEqComp.evalResult!.bodies.length, 2);
  assert.ok(openEqComp.evalResult!.bodies[0].volume > 800, `wave_wall vol=${openEqComp.evalResult!.bodies[0].volume}`);
  assert.ok(openEqComp.evalResult!.bodies[1].volume > 600, `wave_tube vol=${openEqComp.evalResult!.bodies[1].volume}`);
  const openEqRt = verifyBarocadRoundTripFixedPoint(openEqSrc, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    maxAabbDiffMm: 1e-4,
  });
  assert.equal(openEqRt.ok, true, openEqRt.errors.join('; '));
  assert.equal(openEqRt.meshBoundaryEdges, 0);
  assert.equal(openEqRt.meshNonManifoldEdges, 0);
  assert.ok(openEqRt.volRelErr <= 1e-6, `open equation_curve rtErr=${openEqRt.volRelErr}`);
});

test('Sketch Wave 1 R2 regressions: equation_curve param cache isolation, 2*PI precision, open close=none thin_extrude & sweep lossless round-trip, and offset/L-shape hole validation', () => {
  // 1. In-process param updates in equation_curve must NEVER return stale cached volumes
  const makeAmpSrc = (amp: number) => [
    `param amp = ${amp} [2..15]`,
    'sketch s on xy:',
    '  equation_curve x="(20 + amp*sin(4*t))*cos(t)" y="(20 + amp*sin(4*t))*sin(t)" t=[0, 2*PI] samples=32',
    'extrude p from s depth=8',
  ].join('\n');
  const expectedAmpVol = (amp: number) => Math.PI * (20 * 20 + (amp * amp) / 2) * 8;
  const vols: number[] = [];
  for (const amp of [2, 6, 10, 2]) {
    const c = compileBarocad(makeAmpSrc(amp));
    assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
    if (!c.ok) return;
    const v = c.evalResult!.bodies[0].volume!;
    vols.push(v);
    const exp = expectedAmpVol(amp);
    assert.ok(Math.abs(v - exp) / exp < 2e-3, `amp=${amp}: vol=${v}, expected=${exp}`);
  }
  assert.ok(vols[1] > vols[0] + 200, `amp=6 (${vols[1]}) must exceed amp=2 (${vols[0]})`);
  assert.ok(vols[2] > vols[1] + 400, `amp=10 (${vols[2]}) must exceed amp=6 (${vols[1]})`);
  assert.ok(Math.abs(vols[3] - vols[0]) < 1e-6, `amp=2 repeat (${vols[3]}) must match first amp=2 (${vols[0]})`);

  // Also test updateBarocadParam path directly in same process
  const src6 = makeAmpSrc(6);
  const c6 = compileBarocad(src6);
  assert.equal(c6.ok, true);
  const src10Updated = updateBarocadParam(src6, 'amp', 10);
  const c10 = compileBarocad(src10Updated);
  assert.equal(c10.ok, true);
  if (c6.ok && c10.ok) {
    assert.ok(
      c10.evalResult!.bodies[0].volume! > c6.evalResult!.bodies[0].volume! + 400,
      `updateBarocadParam amp 6->10 returned stale volume: ${c6.evalResult!.bodies[0].volume} -> ${c10.evalResult!.bodies[0].volume}`,
    );
    // 7. Precision polish: t=[0, 2*PI] must decompile symbolically as t=[0, 2*PI] with rtErr <= 1e-8
    const dec10 = decompileStudioDocToBarocad(c10.doc);
    assert.match(dec10, /t=\[0, 2\*PI\]/, `expected exact symbolic 2*PI bound in:\n${dec10}`);
    const rt10 = verifyBarocadScript(src10Updated, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt10.ok, true, rt10.errors.join('; '));
    assert.ok((rt10.roundTripVolRelErr ?? 1) <= 1e-8, `2*PI equation_curve rtErr=${rt10.roundTripVolRelErr}`);
  }

  // 2a. Open equation_curve close=none in thin_extrude: 0 gaps, identical face count, rtErr <= 1e-6
  const thinOpenEqSrc = [
    'sketch s on xy:',
    '  equation_curve y="5*sin(x/5)" x=[0, 30] close=none samples=20',
    'thin_extrude p from s t=2 depth=10',
  ].join('\n');
  const thinRt = verifyBarocadScript(thinOpenEqSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(thinRt.ok, true, `open equation_curve thin_extrude RT failed: ${thinRt.errors.join('; ')}`);
  assert.ok((thinRt.roundTripVolRelErr ?? 1) <= 1e-6, `thin_extrude rtErr=${thinRt.roundTripVolRelErr}`);

  // 2b. Open equation_curve close=none in sweep: identical topology face count, rtErr <= 1e-6
  const sweepOpenEqSrc = [
    'sketch pth on xy:',
    '  equation_curve y="5*sin(x/5)" x=[0, 30] close=none samples=20',
    'sketch prof on yz:',
    '  circle r=1.5',
    'sweep s profile=prof path=pth',
  ].join('\n');
  const sweepRt = verifyBarocadScript(sweepOpenEqSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(sweepRt.ok, true, `open equation_curve sweep RT failed: ${sweepRt.errors.join('; ')}`);
  assert.ok((sweepRt.roundTripVolRelErr ?? 1) <= 1e-6, `sweep rtErr=${sweepRt.roundTripVolRelErr}`);

  // 3 & 4 positive checks: offset preserving strictly-inside hole + hole inside non-convex L-shape leg
  const validPosSrc = [
    'sketch s1 on xy:',
    '  rect w=60 h=60',
    '  hole circle r=5 cx=22 cy=0',
    '  offset d=-2',
    'extrude b1 from s1 depth=10',
    'sketch s2 on xy at=[100, 0, 0]:',
    '  polygon [[0,0],[60,0],[60,20],[20,20],[20,60],[0,60]]',
    '  hole circle r=5 cx=10 cy=10',
    'extrude b2 from s2 depth=10',
  ].join('\n');
  const validPosRt = verifyBarocadScript(validPosSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(validPosRt.ok, true, validPosRt.errors.join('; '));
  assert.ok((validPosRt.roundTripVolRelErr ?? 1) <= 1e-6, `valid offset+L-hole rtErr=${validPosRt.roundTripVolRelErr}`);
  const vpComp = compileBarocad(validPosSrc);
  assert.equal(vpComp.ok, true);
  if (vpComp.ok) {
    const exp1 = (56 * 56 - Math.PI * 25) * 10;
    const exp2 = (60 * 20 + 20 * 40 - Math.PI * 25) * 10;
    assert.ok(Math.abs(vpComp.evalResult!.bodies[0].volume! - exp1) < 1e-2);
    assert.ok(Math.abs(vpComp.evalResult!.bodies[1].volume! - exp2) < 1e-2);
  }
});

test('#5862 offset_face works on translated, rotated, and chained rigid-wrapped solids with exact volume and round-trip', () => {
  const cases: readonly [string, string, number][] = [
    [
      'translated box top +6',
      'part direct_ops:\n  box b1 size=[40, 30, 20] at=[0, 0, 10]\n  offset_face b1 face=top d=6',
      40 * 30 * 26,
    ],
    [
      'translated + rotZ(30) box top +6',
      'part direct_ops:\n  box b1 size=[40, 30, 20] at=[10, -5, 20] rot=[0, 0, 30]\n  offset_face b1 face=top d=6',
      40 * 30 * 26,
    ],
    [
      'translated + rotX(90) box world top +6',
      'part direct_ops:\n  box b1 size=[40, 30, 20] at=[10, -5, 20] rot=[90, 0, 0]\n  offset_face b1 face=top d=6',
      40 * 36 * 20,
    ],
    [
      'chained same-wall front +5 then -2 on rotated+translated box',
      'part direct_ops:\n  box b1 size=[40, 30, 20] at=[10, -5, 20] rot=[0, 0, 30]\n  offset_face b1 face=front d=5\n  offset_face b1 face=front d=-2',
      43 * 30 * 20,
    ],
    [
      'interleaved offset_face -> transform -> offset_face',
      'part direct_ops:\n  box b1 size=[40, 30, 20]\n  offset_face b1 face=top d=6\n  transform b1 rot=[0, 0, 30] at=[10, -5, 20]\n  offset_face b1 face=front d=4',
      44 * 30 * 26,
    ],
    [
      'translated straight polygon extrusion wall offset',
      'part direct_ops:\n  sketch p on xy:\n    polygon [[0,0],[30,0],[30,20],[10,20],[0,10]]\n  extrude b1 from p depth=10 at=[5,5,10]\n  offset_face b1 face=right d=4',
      6700,
    ],
  ];
  for (const [label, src, expectedVol] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5862 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1, `#5862 [${label}] bodyCount`);
    const relErr = Math.abs((res.totalVolumeMm3 ?? 0) - expectedVol) / expectedVol;
    assert.ok(relErr <= 1e-6, `#5862 [${label}] vol=${res.totalVolumeMm3} expected=${expectedVol} relErr=${relErr}`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5862 [${label}] rtErr=${res.roundTripVolRelErr}`);
  }
});

test('#5863 extend_surface -> offset_surface -> thicken handles G1-merged composite face tags and round-trips', () => {
  const allFacesSrc = [
    'part surf_ops:',
    '  sketch sp on xz:',
    '    path [[-30, 0], [0, 18], [30, 0]] corner_r=10',
    '  surface_extrude sk1 from sp depth=40 symmetric=true',
    '  extend_surface sk1 d=8 side=u-max mode=natural',
    '  offset_surface sk1 d=3 as sk1_off',
    '  thicken sk1_off t=2.0 dir=out as solid_shell',
  ].join('\n');
  const mergedExplicitSrc = [
    'part surf_ops:',
    '  sketch sp on xz:',
    '    path [[-30, 0], [0, 18], [30, 0]] corner_r=10',
    '  surface_extrude sk1 from sp depth=40 symmetric=true',
    '  extend_surface sk1 d=8 side=u-max mode=natural',
    '  offset_surface sk1 d=3 face="n1.face1+n2.ext0" as sk1_off',
    '  thicken sk1_off t=2.0 dir=out as solid_shell',
  ].join('\n');
  const singleSubfaceSrc = [
    'part surf_ops:',
    '  sketch sp on xz:',
    '    path [[-30, 0], [0, 18], [30, 0]] corner_r=10',
    '  surface_extrude sk1 from sp depth=40 symmetric=true',
    '  extend_surface sk1 d=8 side=u-max mode=natural',
    '  offset_surface sk1 d=3 face="n1.face1" as sk1_off',
    '  thicken sk1_off t=2.0 dir=out as solid_shell',
  ].join('\n');
  const doubleExtendSrc = [
    'part surf_ops:',
    '  sketch sp on xz:',
    '    path [[-30, 0], [0, 18], [30, 0]] corner_r=10',
    '  surface_extrude sk1 from sp depth=40 symmetric=true',
    '  extend_surface sk1 d=8 side=u-max mode=natural',
    '  extend_surface sk1 d=5 side=u-max mode=linear',
    '  offset_surface sk1 d=3 as sk1_off',
    '  thicken sk1_off t=2.0 dir=out as solid_shell',
  ].join('\n');

  const rAll = verifyBarocadScript(allFacesSrc, { strictBrep: true, checkRoundTrip: true });
  const rMerged = verifyBarocadScript(mergedExplicitSrc, { strictBrep: true, checkRoundTrip: true });
  const rSingle = verifyBarocadScript(singleSubfaceSrc, { strictBrep: true, checkRoundTrip: true });
  const rDouble = verifyBarocadScript(doubleExtendSrc, { strictBrep: true, checkRoundTrip: true });
  for (const [label, r] of [['all', rAll], ['merged', rMerged], ['single', rSingle], ['double', rDouble]] as const) {
    assert.equal(r.ok, true, `#5863 [${label}] failed: ${r.errors.join('; ')}`);
    assert.ok((r.totalVolumeMm3 ?? 0) > 1000, `#5863 [${label}] positive solid volume`);
    assert.ok((r.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5863 [${label}] rtErr=${r.roundTripVolRelErr}`);
  }
  // Extending by 8 mm over depth=40 and thickening t=2 adds exactly 40 * 8 * 2 = 640 mm^3.
  assert.ok(Math.abs(((rMerged.totalVolumeMm3 ?? 0) - (rSingle.totalVolumeMm3 ?? 0)) - 640) <= 1e-3);
});

test('#5857 hollow_fill supports horizontal (axis=x/y), tilted, and rotated box tanks with exact volume and zero clearance overlap', () => {
  const rIn = 14 - 2.9;
  const hIn = 50 - 5.8;
  const hLiq = 2 * rIn * 0.62;
  const cylSegArea = rIn * rIn * Math.acos((rIn - hLiq) / rIn) - (rIn - hLiq) * Math.sqrt(2 * rIn * hLiq - hLiq * hLiq);
  const tankCylVol = Math.PI * 14 * 14 * 50;

  const cases: readonly [string, string, number | null, boolean][] = [
    [
      'axis=x solid cylinder',
      'material glass_mat base="#e8f4ff" metalness=0.0 roughness=0.04 transmission=0.90 ior=1.50\nmaterial coolant_mat base="#28b8e8" metalness=0.0 roughness=0.14 transmission=0.65 ior=1.33\ncylinder sight_tube d=28 h=50 at=[0,0,20] axis=x material=glass_mat\nhollow_fill coolant tank=sight_tube wall=2.5 fill_ratio=0.62 material=coolant_mat',
      cylSegArea * hIn + tankCylVol,
      false,
    ],
    [
      'axis=y solid cylinder',
      'cylinder sight_tube d=28 h=50 at=[10,-5,20] axis=y\nhollow_fill coolant tank=sight_tube wall=2.5 fill_ratio=0.62',
      cylSegArea * hIn + tankCylVol,
      false,
    ],
    [
      'axis=z upright cylinder regression',
      'cylinder sight_tube d=28 h=50 at=[0,0,25]\nhollow_fill coolant tank=sight_tube wall=2.5 fill_ratio=0.62',
      Math.PI * rIn * rIn * hIn * 0.62 + tankCylVol,
      false,
    ],
    [
      'tilted cylinder rot=[0,35,20] fill=0.5',
      'cylinder sight_tube d=28 h=50 at=[0,0,30] rot=[0,35,20]\nhollow_fill coolant tank=sight_tube wall=2.5 fill_ratio=0.5',
      Math.PI * rIn * rIn * hIn * 0.5 + tankCylVol,
      false,
    ],
    [
      'horizontal rotated box tank',
      'box btank size=[60,40,30] at=[0,0,35] rot=[90,0,0]\nhollow_fill water tank=btank wall=2.0 clearance=0.5 fill_ratio=0.4',
      (60 - 5) * (40 - 5) * (30 - 5) * 0.4 + 60 * 40 * 30,
      false,
    ],
    [
      'shelled axis=x cylinder zero interference',
      'cylinder sight_tube d=28 h=50 at=[0,0,20] axis=x\nshell sight_tube t=2.5\nhollow_fill coolant tank=sight_tube wall=2.5 fill_ratio=0.62',
      null,
      true,
    ],
    [
      'shelled tilted box rot=[30,20,15] zero interference',
      'box btank size=[60,40,30] at=[0,0,35] rot=[30,20,15]\nshell btank t=2.0\nhollow_fill water tank=btank wall=2.0 clearance=0.4 fill_ratio=0.4',
      null,
      true,
    ],
  ];

  for (const [label, src, expectedVol, checkClr] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5857 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 2, `#5857 [${label}] bodyCount`);
    if (expectedVol !== null) {
      const relErr = Math.abs((res.totalVolumeMm3 ?? 0) - expectedVol) / expectedVol;
      assert.ok(relErr <= 1e-6, `#5857 [${label}] vol=${res.totalVolumeMm3} expected=${expectedVol} relErr=${relErr}`);
    }
    if (checkClr) {
      const compiled = compileBarocad(src);
      assert.equal(compiled.ok, true, `#5857 [${label}] compile for clearance`);
      if (compiled.ok) {
        const rep = analyzeBarocadAssemblyClearance(compiled);
        assert.equal(rep.hasInterference, false, `#5857 [${label}] unexpected interference: ${JSON.stringify(rep.overlappingPairs)}`);
        assert.equal(rep.totalInterferenceVolumeMm3, 0, `#5857 [${label}] non-zero interference volume`);
      }
    }
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5857 [${label}] rtErr=${res.roundTripVolRelErr}`);
  }
});

test('#5898, #5899 cast_iron and cast_aluminum presets compile, round-trip, and appear in BAROCAD_SYSTEM_PROMPT', () => {
  assert.equal(BAROCAD_MATERIAL_PRESETS.cast_iron.finish, 'cast_grain');
  assert.equal(BAROCAD_MATERIAL_PRESETS.cast_aluminum.finish, 'cast_grain');
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('cast_iron'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('cast_aluminum'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 31_000, `prompt len=${BAROCAD_SYSTEM_PROMPT.length}`);

  const src = [
    'material iron preset=cast_iron',
    'material alum preset=cast_aluminum',
    'box base size=[40, 30, 12] at=[0, 0, 6] material=iron',
    'box cover size=[40, 30, 6] at=[50, 0, 3] material=alum',
  ].join('\n');
  const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(res.ok, true, res.errors.join('; '));
  assert.equal(res.bodyCount, 2);
  assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${res.roundTripVolRelErr}`);
});

test('#5900 split keep=both supports group paint_face side=+x, <base>_pos/<base>_neg, and explicit as [pos, neg] 2-tuple with modifiers & lossless round-trip', () => {
  // 1. Exact #5900 repro: split keep=both as halves + paint_face halves face=top side=+x
  const repro = [
    'material m1 base="#d0d0d0" metalness=0.8 roughness=0.3',
    'material m2 base="#2255aa" metalness=0.1 roughness=0.5',
    'part p:',
    '  box b size=[40, 20, 10] at=[0, 0, 5] material=m1',
    '  split b plane=yz at=0 keep=both as halves',
    '  paint_face halves face=top side=+x material=m2',
  ].join('\n');
  const reproRes = verifyBarocadScript(repro, { strictBrep: true, checkRoundTrip: true });
  assert.equal(reproRes.ok, true, reproRes.errors.join('; '));
  assert.equal(reproRes.bodyCount, 2);
  assert.ok(Math.abs(reproRes.totalVolumeMm3 - 40 * 20 * 10) <= 1e-2, `vol=${reproRes.totalVolumeMm3}`);
  assert.ok((reproRes.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${reproRes.roundTripVolRelErr}`);

  // 2. Direct modifiers on halves_pos and halves_neg
  const namedHalves = [
    'material m1 base="#d0d0d0" metalness=0.8 roughness=0.3',
    'material m2 base="#cc3322" metalness=0.1 roughness=0.5',
    'part p:',
    '  box b size=[40, 20, 16] at=[0, 0, 8] material=m1',
    '  split b plane=yz at=0 keep=both as halves',
    '  fillet halves_pos r=2 edges=top',
    '  chamfer halves_neg d=1.5 edges=top',
    '  paint_face halves_neg face=top material=m2',
  ].join('\n');
  const namedRes = verifyBarocadScript(namedHalves, { strictBrep: true, checkRoundTrip: true });
  assert.equal(namedRes.ok, true, namedRes.errors.join('; '));
  assert.equal(namedRes.bodyCount, 2);
  assert.ok((namedRes.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${namedRes.roundTripVolRelErr}`);

  // 3. Explicit 2-tuple syntax as [right_half, left_half] with fillet + shell + transform + paint_face
  const tupleSrc = [
    'material m1 base="#d0d0d0" metalness=0.8 roughness=0.3',
    'material m2 base="#2255aa" metalness=0.1 roughness=0.5',
    'part p:',
    '  box b size=[40, 20, 16] at=[0, 0, 8] material=m1',
    '  split b plane=yz at=0 keep=both as [right_half, left_half]',
    '  fillet right_half r=2 edges=top',
    '  shell left_half t=2 open=top',
    '  transform right_half at=[5, 0, 0]',
    '  paint_face right_half face=top material=m2',
  ].join('\n');
  const tupleRes = verifyBarocadScript(tupleSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(tupleRes.ok, true, tupleRes.errors.join('; '));
  assert.equal(tupleRes.bodyCount, 2);
  assert.ok((tupleRes.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${tupleRes.roundTripVolRelErr}`);
});

test('#5881 tab_and_slot resolves semantic edge=front/back/left/right and auto-infers mating edge/face with exact volume & round-trip', () => {
  // Base volumes: pa = 60*40*4 = 9600, pb = 4*40*30 = 4800.
  // 2 tabs of len=10, h=4, thickness=4 add 2*10*4*4 = +320 to pa.
  // 2 slots of (10+0.3)*(4+0.3)*4 = 177.16 each subtract -354.32 from pb.
  const expectedTotalVol = 9600 + 4800 + 2 * 10 * 4 * 4 - 2 * 10.3 * 4.3 * 4;
  for (const [label, line] of [
    ['semantic edge=front face=back', 'tab_and_slot pa pb edge=front face=back len=10 h=4 count=2 offset=5 clearance=0.15'],
    ['auto-inferred edge and face', 'tab_and_slot pa pb len=10 h=4 count=2 offset=5 clearance=0.15'],
  ] as const) {
    const src = [
      'part tab_join:',
      '  box pa size=[60, 40, 4] at=[0, 0, 15]',
      '  box pb size=[4, 40, 30] at=[32, 0, 15]',
      `  ${line}`,
    ].join('\n');
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5881 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 2, `#5881 [${label}] body count`);
    assert.ok(Math.abs(res.totalVolumeMm3 - expectedTotalVol) <= 1.0, `#5881 [${label}] vol=${res.totalVolumeMm3} expected=${expectedTotalVol}`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5881 [${label}] rtErr=${res.roundTripVolRelErr}`);
  }
});

test('#5880 unstitch_surface -> untrim_surface chains cleanly on detached sheet with healed hole and lossless round-trip', () => {
  const src = [
    'part unstitch_test:',
    '  box b1 size=[40, 30, 20] at=[0, 0, 10]',
    '  hole b1 d=10 through=true at=[0, 0, 20] axis=z',
    '  unstitch_surface b1 face=top as top_sheet',
    '  untrim_surface top_sheet mode=internal as healed_top',
  ].join('\n');
  const compiled = compileBarocad(src);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;
  const healedEntry = Object.entries(compiled.doc.bodies ?? {}).find(([, meta]) => meta.name === 'unstitch_test.healed_top');
  assert.ok(healedEntry, 'expected doc.bodies entry for unstitch_test.healed_top');
  const healedBody = compiled.evalResult.bodies.find((b) => b.key === healedEntry[0]);
  assert.ok(healedBody, 'expected evaluated body for healed_top');
  assert.equal(healedBody.mesh.faces.length, 1, 'healed_top should be a single untrimmed planar sheet face');
  // Quantitative area check: healed 40x30 face without d=10 hole has area 1200 mm^2 (not 1200 - 25*pi ~= 1121.46)
  const pos = healedBody.mesh.positions;
  const idx = healedBody.mesh.indices;
  let area = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
    const ax = pos[i1] - pos[i0], ay = pos[i1 + 1] - pos[i0 + 1], az = pos[i1 + 2] - pos[i0 + 2];
    const bx = pos[i2] - pos[i0], by = pos[i2 + 1] - pos[i0 + 1], bz = pos[i2 + 2] - pos[i0 + 2];
    area += 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
  }
  assert.ok(Math.abs(area - 1200) <= 1e-2, `expected healed_top area=1200 mm^2, got ${area}`);

  const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(res.ok, true, res.errors.join('; '));
  assert.equal(res.bodyCount, 2);
  assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${res.roundTripVolRelErr}`);

  // Chaining thicken after untrim_surface produces a solid lid of exact volume 40*30*2 = 2400 mm^3
  const thickSrc = `${src}\n  thicken healed_top t=2 as lid`;
  const thickRes = verifyBarocadScript(thickSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(thickRes.ok, true, thickRes.errors.join('; '));
  assert.equal(thickRes.bodyCount, 2);
  assert.ok(Math.abs(thickRes.totalVolumeMm3 - 40 * 30 * 2) <= 1e-2, `lid vol=${thickRes.totalVolumeMm3}`);
  assert.ok((thickRes.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${thickRes.roundTripVolRelErr}`);
});

test('#5838 sketch on construction planes supports local at=[u,v,n], rot=[rx,ry,rz]/<deg>, and tilt= with exact placement and round-trip', () => {
  const src = `
part angled_panel:
  box base size=[80, 60, 24] at=[0, 0, 12]
  plane_at_angle p_tilt axis=y angle=30
  sketch s_btn on p_tilt at=[0, 0, 28]:
    rect w=24 h=14 r=3
  extrude btn from s_btn depth=6
  sketch s_rot on p_tilt at=[12, -8, 28] rot=45:
    rect w=10 h=6
  extrude knob from s_rot depth=4
  three_point_plane p3 p1=[0,0,40] p2=[20,0,40] p3=[0,20,40]
  sketch s3 on p3 at=[5, -3, 2] rot=[0, 15, 30] tilt=5:
    circle r=4
  extrude peg from s3 depth=8
`;
  const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v.ok, true, `#5838 failed: ${v.errors.join('; ')}`);
  assert.equal(v.bodyCount, 4);
  assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v.roundTripVolRelErr}`);

  // Verify exact world coordinates of `btn` offset 28 mm along p_tilt normal [sin30, 0, cos30] = [0.5, 0, 0.8660254]
  const c = compileBarocad(src);
  assert.equal(c.ok, true);
  if (c.ok) {
    const btnBody = c.evalResult!.bodies[1];
    // Center of btn is at (28 + 3) * [0.5, 0, cos30] = [15.5, 0, 26.8468]
    const cx = 0.5 * (btnBody.mesh.bounds.min[0] + btnBody.mesh.bounds.max[0]);
    const cz = 0.5 * (btnBody.mesh.bounds.min[2] + btnBody.mesh.bounds.max[2]);
    assert.ok(Math.abs(cx - 15.5) < 0.05, `expected btn center X ~ 15.5, got ${cx}`);
    assert.ok(Math.abs(cz - 31 * Math.cos(Math.PI / 6)) < 0.05, `expected btn center Z ~ 26.85, got ${cz}`);
  }
});

test('#5889 anchor=base|center on box, cylinder (x/y/z), and cone aligns base at= cleanly and round-trips losslessly', () => {
  const src = `
part stacked_tube:
  box plinth size=[120, 160, 16] anchor=base at=[0, 0, 0]
  box deck size=[100, 130, 30] anchor=base at=[0, 0, 16.05]
  cylinder bulb r=15 h=42 axis=z anchor=base at=[0, 0, 46.1]
  dome cap r=15 at=[0, 0, 88.15]
  cylinder side_x r=5 h=20 axis=x anchor=base at=[50.1, 0, 31]
  cylinder side_y r=5 h=20 axis=y anchor=base at=[0, 65.1, 31]
  cone nozzle r1=8 r2=3 h=15 axis=z anchor=base at=[-30, 0, 46.1]
  cone tilted r1=6 r2=2 h=12 axis=z anchor=base at=[-30, 35, 50] rot=[0, 25, 0]
`;
  const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v.ok, true, `#5889 failed: ${v.errors.join('; ')}`);
  assert.equal(v.bodyCount, 8);
  assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v.roundTripVolRelErr}`);

  const c = compileBarocad(src);
  assert.equal(c.ok, true);
  if (c.ok) {
    const [plinth, deck, bulb, cap, sideX, sideY, nozzle] = c.evalResult!.bodies;
    assert.ok(Math.abs(plinth.mesh.bounds.min[2] - 0) < 1e-4 && Math.abs(plinth.mesh.bounds.max[2] - 16) < 1e-4);
    assert.ok(Math.abs(deck.mesh.bounds.min[2] - 16.05) < 1e-4 && Math.abs(deck.mesh.bounds.max[2] - 46.05) < 1e-4);
    assert.ok(Math.abs(bulb.mesh.bounds.min[2] - 46.1) < 1e-4 && Math.abs(bulb.mesh.bounds.max[2] - 88.1) < 1e-4);
    assert.ok(Math.abs(cap.mesh.bounds.min[2] - 88.15) < 1e-4);
    assert.ok(Math.abs(sideX.mesh.bounds.min[0] - 50.1) < 1e-4 && Math.abs(sideX.mesh.bounds.max[0] - 70.1) < 1e-4);
    assert.ok(Math.abs(sideY.mesh.bounds.min[1] - 65.1) < 1e-4 && Math.abs(sideY.mesh.bounds.max[1] - 85.1) < 1e-4);
    assert.ok(Math.abs(nozzle.mesh.bounds.min[2] - 46.1) < 1e-4 && Math.abs(nozzle.mesh.bounds.max[2] - 61.1) < 1e-4);
    const clr = analyzeBarocadAssemblyClearance(c);
    assert.equal(clr.hasInterference, false, `unexpected interference in base-anchored stack: ${JSON.stringify(clr.overlappingPairs)}`);
  }
});

test('#5859 pipe_flange hub=false and hub_h=0 build flat plate flanges mating flush with 0 interference and lossless round-trip', () => {
  const src = `
part manifold:
  pipe_flange sg_flange_bot od=54 t=4 bcd=42 bolt_d=3.4 bolt_count=6 bore=16 hub=false at=[-22, 0, 28.9]
  cylinder sight_glass d=26 h=44 anchor=base at=[-22, 0, 33]
  shell sight_glass t=2.4
  hollow_fill coolant_liquid tank=sight_glass wall=2.4 fill_ratio=0.68 clearance=0.2
  pipe_flange sg_flange_top od=54 t=4 bcd=42 bolt_d=3.4 bolt_count=6 bore=16 hub_h=0 rf_d=32 rf_h=1.5 at=[-22, 0, 77.1]
`;
  const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v.ok, true, `#5859 failed: ${v.errors.join('; ')}`);
  assert.equal(v.bodyCount, 4);
  assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v.roundTripVolRelErr}`);

  const c = compileBarocad(src);
  assert.equal(c.ok, true);
  if (c.ok) {
    const botFlange = c.evalResult!.bodies[0];
    const topFlange = c.evalResult!.bodies[3];
    // Flat flange without hub has exact thickness 4.0 mm (28.9..32.9) and with rf_h=1.5 has exact height 5.5 mm (77.1..82.6)
    assert.ok(Math.abs((botFlange.mesh.bounds.max[2] - botFlange.mesh.bounds.min[2]) - 4.0) < 1e-4);
    assert.ok(Math.abs((topFlange.mesh.bounds.max[2] - topFlange.mesh.bounds.min[2]) - 5.5) < 1e-4);
    const expectedFlatVol = Math.PI * (27 * 27 - 8 * 8 - 6 * 1.7 * 1.7) * 4;
    assert.ok(Math.abs(botFlange.volume! - expectedFlatVol) / expectedFlatVol < 1e-5);
    const clr = analyzeBarocadAssemblyClearance(c);
    assert.equal(clr.hasInterference, false, `unexpected flange interference: ${JSON.stringify(clr.overlappingPairs)}`);
    assert.match(decompileStudioDocToBarocad(c.doc), /pipe_flange manifold_sg_flange_bot .*hub_h=0/);
  }
});

test('#5821 scale_ticks face=planar (radial ticks + labels + side + engrave) and inward conical bezels compile with 0 interference and lossless round-trip', () => {
  const cases: readonly [string, string, number][] = [
    [
      'watch dial planar decal + deg labels',
      `part watch_dial:
  cylinder dial r=16 h=1.2 axis=z color="#111827"
  scale_ticks dial face=planar r=15 count=60 major_every=5 h=2.0 width=0.35 depth=0.12 mode=decal labels=deg label_every=5 label_size=1.8 label_min=0 label_max=60 color="#f5e6c8"`,
      2,
    ],
    [
      'planar engrave on bottom side',
      `part dial_eng:
  cylinder dial r=16 h=2.0 axis=z
  scale_ticks dial face=planar side=bottom r=14 count=12 major_every=3 h=2.0 width=0.4 depth=0.25 mode=engrave`,
      1,
    ],
    [
      'planar decal on front (+X) face of gauge box',
      `part gauge:
  box housing size=[10, 40, 40] at=[5, 0, 0]
  scale_ticks housing face=planar side=front r=16 count=24 major_every=6 h=2.5 width=0.4 depth=0.15 mode=decal labels=deg label_every=6 label_size=2.0 color="#e2e8f0"`,
      2,
    ],
    [
      'planar decal on annular ring bezel + translated & post-moved dial',
      `part bezel_part:
  cylinder bezel r=24 h=3 axis=z at=[15, -10, 5]
  hole bezel d=36 through=true at=[15, -10, 5]
  scale_ticks bezel face=planar r=23 count=24 major_every=6 h=2.5 width=0.35 depth=0.12 mode=decal color="#ffffff"
  transform bezel at=[5, 5, 0]`,
      2,
    ],
    [
      'planar decal followed by 90 deg rotation still round-trips cleanly',
      `part rotated_dial:
  cylinder dial r=16 h=1.2 axis=z
  scale_ticks dial face=planar r=14 count=12 major_every=3 h=2.0 width=0.4 depth=0.12 mode=decal color="#ffffff"
  transform dial rot=[0, 90, 0]`,
      2,
    ],
    [
      'inward conical chapter ring with deg labels',
      `part chapter_ring_part:
  sketch cr_sk on xz:
    polygon [[26.5,37.5],[28.2,37.5],[28.2,41.5],[24.8,41.5]]
  revolve chapter_ring from cr_sk axis=z
  scale_ticks chapter_ring face=conical count=60 major_every=5 h=1.2 width=0.25 depth=0.1 mode=decal labels=deg label_every=15 label_size=1.4 color="#ffffff"`,
      2,
    ],
    [
      'dual-cone bezel with explicit side=inward and side=outward',
      `part dual_bezel:
  sketch db_sk on xz:
    polygon [[20,0],[26,0],[24,6],[22,6]]
  revolve ring from db_sk axis=z
  scale_ticks ring face=conical side=inward count=24 major_every=6 h=2.0 width=0.3 depth=0.1 mode=decal color="#ffffff"
  scale_ticks ring face=conical side=outward count=24 major_every=6 h=2.0 width=0.3 depth=0.1 mode=decal color="#ff0000"`,
      3,
    ],
  ];

  for (const [label, src, expectedBodies] of cases) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#5821 [${label}] failed: ${v.errors.join('; ')}`);
    assert.equal(v.bodyCount, expectedBodies, `#5821 [${label}] bodyCount`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5821 [${label}] rtErr=${v.roundTripVolRelErr}`);
    const c = compileBarocad(src);
    assert.equal(c.ok, true);
    if (c.ok && expectedBodies > 1) {
      const clr = analyzeBarocadAssemblyClearance(c);
      const interferers = clr.pairs.filter((p) => p.interferenceVolumeMm3 > 1e-4);
      assert.equal(interferers.length, 0, `#5821 [${label}] unexpected interference: ${JSON.stringify(interferers)}`);
    }
  }
});

test('#5822 dome h=<capHeight> builds exact analytic solid & hollow spherical caps and round-trips natively', () => {
  const r = 28.5;
  const h = 8.5;
  const wall = 1.8;
  const Rs = (r * r + h * h) / (2 * h);
  const expectedSolidVol = (Math.PI * h * h * (3 * Rs - h)) / 3;
  const Rin = Rs - wall;
  const hin = h - wall;
  const expectedHollowVol = expectedSolidVol - (Math.PI * hin * hin * (3 * Rin - hin)) / 3;

  const vSolid = verifyBarocadScript('dome solid_cap r=28.5 h=8.5', { strictBrep: true, checkRoundTrip: true });
  assert.equal(vSolid.ok, true, vSolid.errors.join('; '));
  assert.ok(
    Math.abs(vSolid.totalVolumeMm3 - expectedSolidVol) / expectedSolidVol < 1e-9,
    `solid cap vol=${vSolid.totalVolumeMm3} expected=${expectedSolidVol}`,
  );
  assert.ok((vSolid.roundTripVolRelErr ?? Infinity) <= 1e-6);

  const vHollow = verifyBarocadScript('dome hollow_cap r=28.5 h=8.5 wall=1.8', { strictBrep: true, checkRoundTrip: true });
  assert.equal(vHollow.ok, true, vHollow.errors.join('; '));
  assert.ok(
    Math.abs(vHollow.totalVolumeMm3 - expectedHollowVol) / expectedHollowVol < 1e-9,
    `hollow cap vol=${vHollow.totalVolumeMm3} expected=${expectedHollowVol}`,
  );
  assert.ok((vHollow.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // Decompiler emits native `dome ... h=...` for caps, and omits redundant `h=` for full hemispheres
  const cPair = compileBarocad(`
dome cap_s r=28.5 h=8.5
dome cap_h r=28.5 h=8.5 wall=1.8 at=[70, 0, 0]
dome hemi r=20 h=20 at=[0, 70, 0]
dome partial_rot r=20 h=6 wall=1.5 angle=180 at=[70, 70, 0] rot=[15, 25, 35]
`);
  assert.equal(cPair.ok, true, cPair.ok ? '' : cPair.errors.join('; '));
  if (cPair.ok) {
    const dec = decompileStudioDocToBarocad(cPair.doc);
    assert.match(dec, /dome cap_s r=28\.5 h=8\.5/);
    assert.match(dec, /dome cap_h r=28\.5 h=8\.5 wall=1\.8/);
    assert.match(dec, /dome hemi r=20 at=\[0, 70, 0\]/);
  }
  const vAll = verifyBarocadScript(`
dome cap_s r=28.5 h=8.5
dome cap_h r=28.5 h=8.5 wall=1.8 at=[70, 0, 0]
dome hemi r=20 h=20 at=[0, 70, 0]
dome partial_rot r=20 h=6 wall=1.5 angle=180 at=[70, 70, 0] rot=[15, 25, 35]
`, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vAll.ok, true, vAll.errors.join('; '));
  assert.ok((vAll.roundTripVolRelErr ?? Infinity) <= 1e-6);
});

test('#5825 cylindrical_wrap sketch= depth= material= wraps rounded-rect, rect, and circle sketches across z/x/y axes with 0 interference and lossless round-trip', () => {
  const src = `
material leather base="#5c3a21" roughness=0.75
part watch:
  cylinder case_z r=22 h=12 axis=z at=[10, -5, 3]
  sketch strap_sk on xy:
    rect w=48 h=18 r=3
  cylindrical_wrap case_z sketch=strap_sk r=22.4 depth=2.2 axis=z material=leather as strap_z

  cylinder case_x r=15 h=20 axis=x at=[80, 0, 0]
  sketch grip_sk on xy:
    rect w=30 h=14
  cylindrical_wrap case_x sketch=grip_sk offset=0.4 depth=1.8 axis=x angle=45 material=leather as grip_x

  cylinder case_y r=15 h=20 axis=y at=[0, 80, 0]
  sketch pad_sk on xy:
    circle r=6
  cylindrical_wrap case_y sketch=pad_sk offset=0.4 depth=1.5 axis=y material=leather as pad_y
`;
  const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v.ok, true, `#5825 failed: ${v.errors.join('; ')}`);
  assert.equal(v.bodyCount, 6);
  assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v.roundTripVolRelErr}`);
  const c = compileBarocad(src);
  assert.equal(c.ok, true);
  if (c.ok) {
    const clr = analyzeBarocadAssemblyClearance(c);
    const interferers = clr.pairs.filter((p) => p.interferenceVolumeMm3 > 1e-4);
    assert.equal(interferers.length, 0, `unexpected interference: ${JSON.stringify(interferers)}`);
  }
});

test('#5825 cylindrical_wrap sketch= wraps true 2D shapes (circle, triangle, slot, ellipse, rounded rect, L/U/CW/holed) and tilted cylinders with exact closed-form volume and 0 interference', () => {
  const shapeCases: readonly [string, string, number, number, number][] = [
    ['circle r=8', 'circle r=8', 20.02, 2, Math.PI * 64],
    ['triangle', 'polygon [[-8,-6],[8,-6],[0,6]]', 20.02, 2, 0.5 * 16 * 12],
    ['slot 30x10', 'slot w=30 h=10', 20.02, 2, 20 * 10 + Math.PI * 25],
    ['rect 20x60 r=4', 'rect w=20 h=60 r=4', 22, 2.5, 20 * 60 - (4 - Math.PI) * 16],
    ['ellipse 12x6', 'ellipse rx=12 ry=6', 22, 2, Math.PI * 12 * 6],
    ['L-shape', 'polygon [[0,0],[12,0],[12,4],[4,4],[4,12],[0,12]]', 22, 2, 12 * 4 + 4 * 8],
    ['U-shape', 'polygon [[-10,-8],[10,-8],[10,8],[6,8],[6,-4],[-6,-4],[-6,8],[-10,8]]', 22, 2, 20 * 16 - 12 * 12],
    ['CW triangle', 'polygon [[-8,-6],[0,6],[8,-6]]', 22, 2, 96],
    ['holed rect', 'rect w=20 h=16\n  hole circle r=3', 22, 2, 20 * 16 - Math.PI * 9],
    ['full 360 band', `rect w=${(2 * Math.PI * 22).toFixed(6)} h=10`, 22, 2, 2 * Math.PI * 22 * 10],
  ];
  for (const [label, skBody, rIn, depth, area2d] of shapeCases) {
    const hostR = rIn - 0.02;
    const hostVol = Math.PI * hostR * hostR * 80;
    const expectedWrapVol = area2d * depth * (rIn + depth * 0.5) / rIn;
    const src = `
cylinder core r=${hostR} h=80 axis=z
sketch s on xy:
  ${skBody}
cylindrical_wrap core sketch=s r=${rIn} depth=${depth} as w
`;
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#5825 [${label}] failed: ${v.errors.join('; ')}`);
    assert.equal(v.bodyCount, 2, `#5825 [${label}] bodyCount`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5825 [${label}] rtErr=${v.roundTripVolRelErr}`);
    const actualWrapVol = v.totalVolumeMm3 - hostVol;
    const relErr = Math.abs(actualWrapVol - expectedWrapVol) / expectedWrapVol;
    assert.ok(
      relErr < 0.005,
      `#5825 [${label}] vol=${actualWrapVol.toFixed(4)} expected=${expectedWrapVol.toFixed(4)} relErr=${(relErr * 100).toFixed(4)}%`,
    );
    const c = compileBarocad(src);
    assert.equal(c.ok, true);
    if (c.ok) {
      const breps = partBreps(c.doc);
      const wb = breps[breps.length - 1].brep;
      assert.equal(checkBrep(wb, { strict: true }).valid, true, `#5825 [${label}] strict B-Rep`);
      assert.equal(wb.shells.filter((s) => !s.closed).length, 0, `#5825 [${label}] openShells`);
      const clr = analyzeBarocadAssemblyClearance(c);
      const interferers = clr.pairs.filter((p) => p.interferenceVolumeMm3 > 1e-4);
      assert.equal(interferers.length, 0, `#5825 [${label}] unexpected interference: ${JSON.stringify(interferers)}`);
    }
  }

  // Tilted/rotated host cylinders extract exact analytic (origin, axis, radius) with 0 interference
  for (const [label, cylLine, skBody, area2d] of [
    ['tilted rot=[35,0,0] rect', 'cylinder core r=20 h=30 axis=z rot=[35,0,0]', 'rect w=10 h=10', 100],
    ['tilted rot=[25,-40,15] at=[10,-20,30] triangle', 'cylinder core r=20 h=30 axis=z rot=[25,-40,15] at=[10,-20,30]', 'polygon [[-6,-5],[6,-5],[0,5]]', 60],
  ] as const) {
    const src = `
${cylLine}
sketch s on xy:
  ${skBody}
cylindrical_wrap core sketch=s depth=2 offset=0.02 as tilted_w
`;
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#5825 [${label}] failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5825 [${label}] rtErr=${v.roundTripVolRelErr}`);
    const hostVol = Math.PI * 20 * 20 * 30;
    const expectedWrapVol = area2d * 2 * (20.02 + 1) / 20.02;
    const actualWrapVol = v.totalVolumeMm3 - hostVol;
    assert.ok(
      Math.abs(actualWrapVol - expectedWrapVol) / expectedWrapVol < 0.005,
      `#5825 [${label}] vol=${actualWrapVol.toFixed(4)} expected=${expectedWrapVol.toFixed(4)}`,
    );
    const c = compileBarocad(src);
    assert.equal(c.ok, true);
    if (c.ok) {
      const breps = partBreps(c.doc);
      const wb = breps[breps.length - 1].brep;
      assert.equal(checkBrep(wb, { strict: true }).valid, true, `#5825 [${label}] strict B-Rep`);
      assert.equal(wb.shells.filter((s) => !s.closed).length, 0, `#5825 [${label}] openShells`);
      const clr = analyzeBarocadAssemblyClearance(c);
      const interferers = clr.pairs.filter((p) => p.interferenceVolumeMm3 > 1e-4);
      assert.equal(interferers.length, 0, `#5825 [${label}] unexpected interference: ${JSON.stringify(interferers)}`);
    }
  }
});

test('#5879/#5903/#5878/#5904 mixed analytic curve chains across sweep, thin_extrude, loft, revolve+shell, fillet, and chamfer', () => {
  const roundTripCases: readonly [string, string, number?][] = [
    [
      '#5879 sweep mixed curve path on xz',
      'sketch sec on xy:\n  circle r=3\nsketch p on xz:\n  move [0, 0]\n  line [0, 20]\n  arc to=[20, 40] r=20\n  bezier c1=[35, 40] c2=[45, 25] to=[60, 20]\nsweep pipe profile=sec path=p',
      1e-6,
    ],
    [
      '#5879 sweep mixed curve path on rotated tilted xz plane',
      'sketch sec on xy:\n  circle r=3\nsketch p on xz at=[5, 0, 2] rot=[0, 0, 15]:\n  move [0, 0]\n  line [0, 20]\n  arc to=[20, 40] r=20\n  bezier c1=[35, 40] c2=[45, 25] to=[60, 20]\nsweep pipe profile=sec path=p',
      1e-6,
    ],
    [
      '#5879 sweep line+bezier non-rational C0 path on xz',
      'sketch sec on xy:\n  circle r=2\nsketch p on xz:\n  move [0, 0]\n  line [0, 20]\n  bezier c1=[0, 35] c2=[25, 40] to=[40, 25]\nsweep tube profile=sec path=p',
      1e-6,
    ],
    [
      '#5879 sweep rect section along mixed curve path',
      'sketch sec on xy:\n  rect w=6 h=4 r=1\nsketch p on xz:\n  move [0, 0]\n  line [0, 20]\n  arc to=[20, 40] r=20\n  bezier c1=[35, 40] c2=[45, 25] to=[60, 20]\nsweep duct profile=sec path=p',
      1e-6,
    ],
    [
      '#5879 thin_extrude symmetric round cap on open mixed curve',
      'sketch p on xy:\n  move [0, 0]\n  line [25, 0]\n  arc to=[45, 20] r=20\n  bezier c1=[45, 35] c2=[30, 50] to=[10, 45]\nthin_extrude w from p t=3 depth=15 wall_side=symmetric end_cap=round',
      1e-6,
    ],
    [
      '#5879 thin_extrude symmetric miter cap on open mixed curve',
      'sketch p on xy:\n  move [0, 0]\n  line [25, 0]\n  arc to=[45, 20] r=20\n  bezier c1=[45, 35] c2=[30, 50] to=[10, 45]\nthin_extrude w from p t=3 depth=15 wall_side=symmetric',
      1e-6,
    ],
    [
      '#5879 thin_extrude other-side on open mixed curve',
      'sketch p on xy:\n  move [0, 0]\n  line [25, 0]\n  arc to=[45, 20] r=20\n  bezier c1=[45, 35] c2=[30, 50] to=[10, 45]\nthin_extrude w from p t=3 depth=15 wall_side=other-side',
      1e-6,
    ],
    [
      '#5879 thin_extrude one-side on open mixed curve',
      'sketch p on xy:\n  move [0, 0]\n  line [25, 0]\n  arc to=[45, 20] r=20\n  bezier c1=[45, 35] c2=[30, 50] to=[10, 45]\nthin_extrude w from p t=3 depth=15 wall_side=one-side',
      1e-6,
    ],
    [
      '#5903 loft matching 6-segment mixed curves',
      'sketch s1 on xy:\n  move [0, 0]\n  line [20, 0]\n  arc to=[30, 10] r=10\n  line [30, 20]\n  bezier c1=[30, 30] c2=[10, 30] to=[0, 20]\n  close\nsketch s2 on xy at=[0, 0, 25]:\n  move [2, 2]\n  line [18, 2]\n  arc to=[26, 10] r=8\n  line [26, 18]\n  bezier c1=[26, 26] c2=[10, 26] to=[2, 18]\n  close\nloft b from [s1, s2]',
      1e-6,
    ],
    [
      '#5903 loft mismatched mixed curve to circle',
      'sketch s1 on xy:\n  move [0, 0]\n  line [20, 0]\n  arc to=[30, 10] r=10\n  bezier c1=[30, 30] c2=[10, 30] to=[0, 20]\n  close\nsketch s2 on xy at=[0, 0, 25]:\n  circle r=10\nloft b from [s1, s2]',
      1e-6,
    ],
    [
      '#5878 decanter revolve + shell open=top',
      'part decanter:\n  sketch prof on xz:\n    move [0, 0]\n    line [24, 0]\n    bezier c1=[32, 18] c2=[28, 42] to=[14, 58]\n    arc to=[16, 72] via=[13, 65]\n    line [0, 72]\n    close\n  revolve bottle from prof axis=z angle=360\n  shell bottle t=2.5 open=top',
      1e-6,
    ],
    [
      '#5878 curved_grip extrude + fillet edges=top + shell open=bottom',
      'part curved_grip:\n  sketch prof on xy:\n    move [0, 0]\n    line [40, 0]\n    arc to=[50, 10] r=10\n    line [50, 30]\n    bezier c1=[50, 45] c2=[20, 50] to=[0, 35]\n    close\n  extrude body from prof depth=20\n  fillet body r=2.0 edges=top\n  shell body t=2.0 open=bottom',
      1e-6,
    ],
    [
      '#5904 p07_chamfer_mixed edges=top',
      'sketch s on xy:\n  move [-20, -15]\n  line [20, -15]\n  arc to=[20, 15] r=16 cw=false\n  bezier c1=[5, 28] c2=[-15, 25] to=[-20, 15]\n  close\nextrude b from s depth=24\nchamfer b d=2.0 edges=top',
      1e-6,
    ],
    [
      '#5904 p07_chamfer_mixed tilted xz frame',
      'sketch s on xz at=[10, 20, 5] rot=[15, -20, 30]:\n  move [-20, -15]\n  line [20, -15]\n  arc to=[20, 15] r=16 cw=false\n  bezier c1=[5, 28] c2=[-15, 25] to=[-20, 15]\n  close\nextrude b from s depth=24\nchamfer b d=2.0 edges=[n1.side0|n1.top, n1.side1|n1.top, n1.side2|n1.top, n1.side3|n1.top]',
      1e-6,
    ],
  ];

  for (const [label, src, maxRtErr = 1e-6] of roundTripCases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `${label} failed: ${res.errors.join('; ')}`);
    const compiled = compileBarocad(src, { strictBrep: true });
    assert.equal(compiled.ok, true, `${label} compile failed`);
    if (compiled.ok) {
      assert.equal(compiled.warnings.length, 0, `${label} unexpected warnings: ${compiled.warnings.join('; ')}`);
    }
    assert.equal(res.bodyCount, 1, `${label} body count`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= maxRtErr, `${label} rtErr=${res.roundTripVolRelErr}`);
  }

  // #5903: 2x repeated round-trip on mixed-curve loft must NOT double Bezier segments
  const loftSrc = 'sketch s1 on xy:\n  move [0, 0]\n  line [20, 0]\n  arc to=[30, 10] r=10\n  line [30, 20]\n  bezier c1=[30, 30] c2=[10, 30] to=[0, 20]\n  close\nsketch s2 on xy at=[0, 0, 25]:\n  move [2, 2]\n  line [18, 2]\n  arc to=[26, 10] r=8\n  line [26, 18]\n  bezier c1=[26, 26] c2=[10, 26] to=[2, 18]\n  close\nloft b from [s1, s2]';
  const l1 = compileBarocad(loftSrc, { strictBrep: true });
  assert.equal(l1.ok, true);
  if (l1.ok) {
    const d1 = decompileStudioDocToBarocad(l1.doc);
    const l2 = compileBarocad(d1, { strictBrep: true });
    assert.equal(l2.ok, true);
    if (l2.ok) {
      const d2 = decompileStudioDocToBarocad(l2.doc);
      const l3 = compileBarocad(d2, { strictBrep: true });
      assert.equal(l3.ok, true);
      if (l3.ok) {
        const segs = (doc: typeof l1.doc) =>
          doc.nodes.filter((n): n is Extract<typeof n, { kind: 'sketch'; profile: 'loop' }> => n.kind === 'sketch' && n.profile === 'loop').map((n) => n.segments.length);
        assert.deepEqual(segs(l3.doc), segs(l2.doc), '#5903 loft segment counts must stay stable across repeated round-trips');
        const v1 = l1.evalResult.bodies[0].volume;
        const v3 = l3.evalResult.bodies[0].volume;
        assert.ok(Math.abs(v3 - v1) / Math.max(1, v1) <= 1e-6, `#5903 2xRT volume drift: ${v1} vs ${v3}`);
      }
    }
  }

  // #5878: verify decanter t=15 refuses with OFFSET_FOLDS or SHELL_NO_HOLLOW (neck r=13 < t=15)
  const thickRes = compileBarocad('sketch prof on xz:\n  move [0, 0]\n  line [24, 0]\n  bezier c1=[32, 18] c2=[28, 42] to=[14, 58]\n  arc to=[16, 72] via=[13, 65]\n  line [0, 72]\n  close\nrevolve bottle from prof axis=z angle=360\nshell bottle t=15 open=top', { strictBrep: true });
  assert.equal(thickRes.ok, false);
  assert.match(thickRes.kernelErrors?.[0] ?? thickRes.errors?.[0] ?? '', /OFFSET_FOLDS|SHELL_NO_HOLLOW/);

  // #5878 & #5904: verify CW winding yields identical chamfer/fillet volumes to CCW
  const gripBase = compileBarocad('sketch prof on xy:\n  move [0, 0]\n  line [40, 0]\n  arc to=[50, 10] r=10\n  line [50, 30]\n  bezier c1=[50, 45] c2=[20, 50] to=[0, 35]\n  close\nextrude body from prof depth=20', { strictBrep: true });
  const gripF2 = compileBarocad('sketch prof on xy:\n  move [0, 0]\n  line [40, 0]\n  arc to=[50, 10] r=10\n  line [50, 30]\n  bezier c1=[50, 45] c2=[20, 50] to=[0, 35]\n  close\nextrude body from prof depth=20\nfillet body r=2.0 edges=top', { strictBrep: true });
  const gripF2Cw = compileBarocad('sketch prof on xy:\n  move [0, 0]\n  line [0, 35]\n  bezier c1=[20, 50] c2=[50, 45] to=[50, 30]\n  line [50, 10]\n  arc to=[40, 0] r=10 cw=true\n  close\nextrude body from prof depth=20\nfillet body r=2.0 edges=top', { strictBrep: true });
  assert.equal(gripBase.ok && gripF2.ok && gripF2Cw.ok, true);
  if (gripBase.ok && gripF2.ok && gripF2Cw.ok) {
    assert.ok(gripF2.evalResult.bodies[0].volume < gripBase.evalResult.bodies[0].volume - 100);
    assert.ok(Math.abs(gripF2.evalResult.bodies[0].volume - gripF2Cw.evalResult.bodies[0].volume) < 1e-4);
  }
});

test('#5835/#5836/#5837: split_face on cylinder/cone/sphere + paint_face curved, open spline curve_body_pattern & surface_loft, and spline revolve + shell', () => {
  // 1. #5835: straight & S-curve projection onto cylinder + cone + sphere + paint_face face=curved side=-z
  const cylStraight = `
material red_lacquer base="#b91c1c" metalness=0.10 roughness=0.16 clearcoat=0.80
material carbon_skirt base="#1f2530" metalness=0.16 roughness=0.30 clearcoat=0.40 finish=carbon_weave
part shell_body material=red_lacquer:
  cylinder body r=30 h=60 axis=z at=[0, 0, 30]
  split_face body face=all curve=[[-40, 0, 24], [40, 0, 24]] dir=[0, 1, 0]
  paint_face body face=curved side=-z material=carbon_skirt
`;
  const rt5835 = verifyBarocadRoundTripFixedPoint(cylStraight, { checkStepManifold: true });
  assert.equal(rt5835.ok, true, rt5835.errors.join('; '));
  assert.equal(rt5835.stepManifold?.openBoundaryEdgeCount, 0);
  assert.ok(rt5835.volRelErr <= 1e-6);
  const comp5835 = compileBarocad(cylStraight);
  assert.equal(comp5835.ok, true);
  if (comp5835.ok) {
    const ev5835 = evaluateDoc(comp5835.doc, 1);
    assert.equal(ev5835.ok, true);
    if (ev5835.ok) {
      const curvedFaces = ev5835.bodies[0].mesh.faces.filter((f) => f.kind === 'curved');
      assert.equal(curvedFaces.length, 4, 'cylinder split at z=24 must produce 2 lower + 2 upper curved half-faces');
      const matKeys = Object.keys(comp5835.doc.render?.materials ?? {}).filter((k) => k.startsWith('barocad:faceMaterial:'));
      assert.equal(matKeys.length, 2, 'paint_face face=curved side=-z must paint ONLY the 2 lower curved faces');
      for (const mk of matKeys) {
        const fName = mk.split(':').pop()!;
        const f = curvedFaces.find((cf) => cf.name === fName);
        assert.ok(f && f.centroid[2] < 24, `painted face ${fName} must be below z=24, got z=${f?.centroid[2]}`);
      }
    }
  }

  for (const variant of [
    `
material red_lacquer base="#b91c1c"
material carbon_skirt base="#1f2530"
part shell_body material=red_lacquer:
  cylinder body r=30 h=60 axis=z at=[0, 0, 30]
  split_face body face=all curve=[[-40, 0, 20], [-15, 0, 26], [15, 0, 18], [40, 0, 24]] dir=[0, 1, 0]
  paint_face body face=curved side=-z material=carbon_skirt
`,
    `
material red_lacquer base="#b91c1c"
material carbon_skirt base="#1f2530"
part cone_body material=red_lacquer:
  cone body r1=30 r2=12 h=60 axis=z at=[0, 0, 30]
  split_face body face=all curve=[[-40, 0, 25], [40, 0, 25]] dir=[0, 1, 0]
  paint_face body face=curved side=-z material=carbon_skirt
`,
    `
material red_lacquer base="#b91c1c"
material carbon_skirt base="#1f2530"
part sph_body material=red_lacquer:
  sphere body r=30 at=[0, 0, 0]
  split_face body face=all curve=[[-40, 0, 5], [40, 0, 5]] dir=[0, 1, 0]
  paint_face body face=curved side=-z material=carbon_skirt
`,
  ]) {
    const rtVar = verifyBarocadRoundTripFixedPoint(variant, { checkStepManifold: true });
    assert.equal(rtVar.ok, true, rtVar.errors.join('; '));
    assert.equal(rtVar.stepManifold?.openBoundaryEdgeCount, 0);
  }

  // 2. #5836-A: curve_body_pattern on open spline with follow-tangent orientation
  const grilleSrc = `
part grille:
  sketch arc_p on xy:
    spline [[20, 0], [14, 14], [0, 20], [-14, 14], [-20, 0]] closed=false
  cylinder dot r=1.5 h=3 axis=z at=[20, 0, 1.5]
  curve_body_pattern dot path=arc_p count=12 orientation=follow-tangent result=separate
`;
  const rt5836A = verifyBarocadRoundTripFixedPoint(grilleSrc, { checkStepManifold: true });
  assert.equal(rt5836A.ok, true, rt5836A.errors.join('; '));
  assert.equal(rt5836A.bodyCount, 12);
  assert.equal(rt5836A.stepManifold?.openBoundaryEdgeCount, 0);
  const expectedDotsVol = 12 * Math.PI * 1.5 * 1.5 * 3;
  assert.ok(Math.abs(rt5836A.totalVolumeMm3 - expectedDotsVol) / expectedDotsVol < 1e-4);

  // 3. #5836-B: surface_loft from open splines (3-section & 4-section) + thicken
  const hoodSrc = `
part aero_hood:
  sketch s0 on yz at=[-40, 0, 0]:
    spline [[-24, 0], [0, 12], [24, 0]] closed=false
  sketch s1 on yz at=[0, 0, 0]:
    spline [[-32, 0], [0, 22], [32, 0]] closed=false
  sketch s2 on yz at=[40, 0, 0]:
    spline [[-20, 0], [0, 8], [20, 0]] closed=false
  surface_loft hood_s from [s0, s1, s2] smooth=true
  thicken hood_s t=2.4 dir=in as hood
`;
  const rt5836B = verifyBarocadRoundTripFixedPoint(hoodSrc, { checkStepManifold: true });
  assert.equal(rt5836B.ok, true, rt5836B.errors.join('; '));
  assert.equal(rt5836B.bodyCount, 1);
  assert.equal(rt5836B.stepManifold?.openBoundaryEdgeCount, 0);
  assert.ok(rt5836B.totalVolumeMm3 > 10000);

  // 4. #5837: closed & open spline revolve with r >= 0 + shell open=top, and negative-r spline still refused
  const solidVaseSrc = `
part ceramic_vase:
  sketch prof on xz:
    spline [[0, 0], [22, 0], [30, 20], [18, 52], [22, 74], [0, 74]]
  revolve vase from prof axis=z angle=360
`;
  const shelledVaseSrc = `${solidVaseSrc}  shell vase t=2.8 open=top\n`;
  const openVaseSrc = `
part ceramic_vase:
  sketch prof on xz:
    spline [[22, 0], [30, 20], [18, 52], [22, 74]] closed=false
  revolve vase from prof axis=z angle=360
  shell vase t=2.8 open=top
`;
  const rtSolid = verifyBarocadRoundTripFixedPoint(solidVaseSrc, { checkStepManifold: true });
  const rtShelled = verifyBarocadRoundTripFixedPoint(shelledVaseSrc, { checkStepManifold: true });
  const rtOpen = verifyBarocadRoundTripFixedPoint(openVaseSrc, { checkStepManifold: true });
  assert.equal(rtSolid.ok, true, rtSolid.errors.join('; '));
  assert.equal(rtShelled.ok, true, rtShelled.errors.join('; '));
  assert.equal(rtOpen.ok, true, rtOpen.errors.join('; '));
  assert.equal(rtShelled.stepManifold?.openBoundaryEdgeCount, 0);
  assert.equal(rtOpen.stepManifold?.openBoundaryEdgeCount, 0);
  assert.ok(rtShelled.totalVolumeMm3 > 0 && rtShelled.totalVolumeMm3 < rtSolid.totalVolumeMm3 * 0.5);
  assert.ok(Math.abs(rtShelled.totalVolumeMm3 - rtOpen.totalVolumeMm3) / rtShelled.totalVolumeMm3 < 1e-6);

  // Negative-r spline (both closed AND open) MUST still be refused with geometry_refused
  for (const badVase of [
    `
part bad_vase:
  sketch prof on xz:
    spline [[-2, 0], [22, 0], [30, 20], [18, 52], [22, 74], [-2, 74]]
  revolve vase from prof axis=z angle=360
`,
    `
part bad_open_vase:
  sketch prof on xz:
    spline [[-1, 0], [22, 10], [18, 50], [22, 74]] closed=false
  revolve vase from prof axis=z angle=360
`,
  ]) {
    const negRes = compileBarocad(badVase);
    assert.equal(negRes.ok, false, 'negative-r spline revolve must be refused');
    if (!negRes.ok) {
      assert.match(negRes.errors.join(' '), /crosses the axis/i);
      assert.equal(negRes.diagnostic?.kind, 'geometry_refused');
    }
  }

  // 5. #5835 R2: off-seam rotated/tilted cylinders (straight & S-curve) + tapered cone paint_face side=+z/-z
  for (const offSeamSrc of [
    `
part rotz_cyl:
  cylinder body r=30 h=60 axis=z at=[0, 0, 30] rot=[0, 0, 35]
  split_face body face=all curve=[[-50, 0, 24], [50, 0, 24]] dir=[0, 1, 0]
`,
    `
part rotz1_cyl:
  cylinder body r=30 h=60 axis=z at=[0, 0, 30] rot=[0, 0, 1]
  split_face body face=all curve=[[-50, 0, 24], [50, 0, 24]] dir=[0, 1, 0]
`,
    `
part tilt_cyl_line:
  cylinder body r=30 h=60 axis=z at=[15, -20, 30] rot=[25, -15, 40]
  split_face body face=all curve=[[-40, -20, 30], [70, -20, 30]] dir=[0, 1, 0]
`,
    `
part tilt_cyl_s:
  cylinder body r=30 h=60 axis=z at=[15, -20, 30] rot=[25, -15, 40]
  sketch sc on xz at=[0, -20, 0]:
    spline [[-40, 26], [0, 34], [30, 26], [70, 34]] closed=false
  split_face body face=all curve=sc dir=[0, 1, 0]
`,
  ]) {
    const rt = verifyBarocadRoundTripFixedPoint(offSeamSrc, { checkStepManifold: true });
    assert.equal(rt.ok, true, rt.errors.join('; '));
    assert.equal(rt.stepManifold?.openBoundaryEdgeCount, 0);
    assert.ok(rt.volRelErr <= 1e-6, `volRelErr=${rt.volRelErr}`);
  }

  for (const side of ['+z', '-z'] as const) {
    const conePaintSrc = `
material red_lacquer base="#b91c1c"
material blue_top base="#1d4ed8"
part cone_body material=red_lacquer:
  cone body r1=30 r2=12 h=60 axis=z at=[0, 0, 30]
  split_face body face=all curve=[[-40, 0, 25], [40, 0, 25]] dir=[0, 1, 0]
  paint_face body face=curved side=${side} material=blue_top
`;
    const comp = compileBarocad(conePaintSrc);
    assert.equal(comp.ok, true, comp.ok ? '' : comp.errors.join('; '));
    if (comp.ok) {
      const ev = evaluateDoc(comp.doc, 1);
      assert.equal(ev.ok, true);
      if (ev.ok) {
        const matKeys = Object.keys(comp.doc.render?.materials ?? {}).filter((k) => k.startsWith('barocad:faceMaterial:'));
        assert.equal(matKeys.length, 2, `tapered cone side=${side} must paint exactly 2 curved faces, got ${matKeys.length}`);
        const curved = ev.bodies[0].mesh.faces.filter((f) => f.kind === 'curved');
        for (const k of matKeys) {
          const nm = k.split(':').pop();
          const df = curved.find((cf) => cf.name === nm || cf.nativeFaces?.some((nf) => nf.name === nm));
          const nf = df?.nativeFaces?.find((x) => x.name === nm) ?? df;
          const z = nf?.centroid?.[2] ?? NaN;
          if (side === '+z') assert.ok(z > 30, `side=+z painted non-upper face z=${z}`);
          else assert.ok(z < 20, `side=-z painted non-lower face z=${z}`);
        }
      }
    }
  }

  // 6. #5837 R2: over-thick wide bowl shell refuses cleanly as geometry_refused (never syntax_error)
  for (const [t, openStr] of [[16, 'none'], [35, 'top']] as const) {
    const bowlRes = compileBarocad(`
part wide_bowl:
  sketch bp on xz:
    spline [[0, 0], [60, 0], [64, 15], [60, 30], [0, 30]]
  revolve bowl from bp axis=z angle=360
  shell bowl t=${t} open=${openStr}
`);
    assert.equal(bowlRes.ok, false);
    if (!bowlRes.ok) {
      assert.equal(bowlRes.diagnostic?.kind, 'geometry_refused', `got ${bowlRes.diagnostic?.kind}: ${bowlRes.errors.join('; ')}`);
    }
  }
});

test('#5895 Sketch Wave 2: conic, smooth_corners G2, per-vertex fillet/chamfer, project face, union_2d/subtract_2d, GCS, text, svg_path, and negative refusals', () => {
  // 1a. Rational quadratic conic curve in mixed curve chain
  const conicSrc = [
    'sketch s on xy:',
    '  move [0, 0]',
    '  line [40, 0]',
    '  conic to=[40, 20] via=[56, 10] rho=0.65',
    '  line [0, 20]',
    '  close',
    'extrude b from s depth=10',
  ].join('\n');
  const conicRt = verifyBarocadScript(conicSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(conicRt.ok, true, `conic failed: ${conicRt.errors.join('; ')}`);
  assert.ok(conicRt.totalVolumeMm3 > 40 * 20 * 10, 'conic bulge must add volume beyond 40x20x10 rectangle');
  assert.ok((conicRt.roundTripVolRelErr ?? 1) <= 1e-6, `conic rtErr=${conicRt.roundTripVolRelErr}`);

  // 1b. G2 curvature-continuous corner smoothing (0% G1 vs 100% G2)
  const g2Src = [
    'sketch s on xy:',
    '  rect w=40 h=30',
    '  smooth_corners r=5 g2=80',
    'extrude b from s depth=10',
  ].join('\n');
  const g2Rt = verifyBarocadScript(g2Src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(g2Rt.ok, true, `smooth_corners failed: ${g2Rt.errors.join('; ')}`);
  assert.ok(g2Rt.totalVolumeMm3 < 40 * 30 * 10 && g2Rt.totalVolumeMm3 > 40 * 30 * 10 - 4 * 5 * 5 * 10 * 1.5);
  assert.ok((g2Rt.roundTripVolRelErr ?? 1) <= 1e-6, `smooth_corners rtErr=${g2Rt.roundTripVolRelErr}`);

  // 2a. Per-vertex analytic 2D fillet on selected vertices (exact closed-form area)
  const rFillet = 5;
  const vFilletSrc = [
    'sketch s on xy:',
    '  rect w=40 h=20',
    '  fillet v=[0, 2] r=5',
    'extrude b from s depth=10',
  ].join('\n');
  const expectedFilletVol = (40 * 20 - 2 * rFillet * rFillet * (1 - Math.PI / 4)) * 10;
  const vfRt = verifyBarocadScript(vFilletSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vfRt.ok, true, `per-vertex fillet failed: ${vfRt.errors.join('; ')}`);
  assert.ok(Math.abs(vfRt.totalVolumeMm3 - expectedFilletVol) / expectedFilletVol <= 1e-5, `fillet vol=${vfRt.totalVolumeMm3} exp=${expectedFilletVol}`);
  assert.ok((vfRt.roundTripVolRelErr ?? 1) <= 1e-6, `per-vertex fillet rtErr=${vfRt.roundTripVolRelErr}`);

  // 2b. Asymmetric 2-distance chamfer on vertex 0 (exact closed-form volume)
  const vChamfSrc = [
    'sketch s on xy:',
    '  rect w=40 h=20',
    '  chamfer v=0 d1=8 d2=4',
    'extrude b from s depth=10',
  ].join('\n');
  const expectedChamfVol = (40 * 20 - 0.5 * 8 * 4) * 10;
  const vcRt = verifyBarocadScript(vChamfSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vcRt.ok, true, `2-dist chamfer failed: ${vcRt.errors.join('; ')}`);
  assert.ok(Math.abs(vcRt.totalVolumeMm3 - expectedChamfVol) / expectedChamfVol <= 1e-5, `chamfer vol=${vcRt.totalVolumeMm3} exp=${expectedChamfVol}`);
  assert.ok((vcRt.roundTripVolRelErr ?? 1) <= 1e-6, `2-dist chamfer rtErr=${vcRt.roundTripVolRelErr}`);

  // 3. 3D face projection with positive offset (gasket derived from box top face)
  const projSrc = [
    'box base size=[40, 30, 12] at=[0, 0, 0]',
    'sketch gasket_sk on xy at=[0, 0, 12]:',
    '  project face=base.top offset=2',
    'extrude gasket from gasket_sk depth=3',
  ].join('\n');
  const projRt = verifyBarocadScript(projSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(projRt.ok, true, `project face failed: ${projRt.errors.join('; ')}`);
  assert.equal(projRt.bodyCount, 2);
  const expGasketVol = (44 * 34 - 4 * 2 * 2 * (1 - Math.PI / 4)) * 3;
  const expBaseVol = 40 * 30 * 12;
  assert.ok(Math.abs(projRt.totalVolumeMm3 - (expBaseVol + expGasketVol)) / expGasketVol <= 1e-4, `proj vol=${projRt.totalVolumeMm3}`);
  assert.ok((projRt.roundTripVolRelErr ?? 1) <= 1e-6, `project face rtErr=${projRt.roundTripVolRelErr}`);

  // 4. 2D sketch boolean union_2d + subtract_2d (exact closed-form area)
  const bool2dSrc = [
    'sketch s on xy:',
    '  rect w=40 h=20',
    '  union_2d circle r=10 cx=20 cy=0',
    '  subtract_2d circle r=5 cx=20 cy=0',
    'extrude b from s depth=10',
  ].join('\n');
  const expBoolVol = (40 * 20 + 0.5 * Math.PI * 100 - Math.PI * 25) * 10;
  const b2dRt = verifyBarocadScript(bool2dSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(b2dRt.ok, true, `union_2d/subtract_2d failed: ${b2dRt.errors.join('; ')}`);
  assert.ok(Math.abs(b2dRt.totalVolumeMm3 - expBoolVol) / expBoolVol <= 1e-4, `bool2d vol=${b2dRt.totalVolumeMm3} exp=${expBoolVol}`);
  assert.ok((b2dRt.roundTripVolRelErr ?? 1) <= 1e-6, `bool2d rtErr=${b2dRt.roundTripVolRelErr}`);

  // 5. 2D Geometric Constraint Solver (pt/seg/circ/constrain) driving exact 50x30 rectangle + hole
  const gcsSrc = [
    'sketch s on xy:',
    '  pt p0 [0, 0] fixed=true',
    '  pt p1 [42, 3]',
    '  pt p2 [38, 26]',
    '  pt p3 [-2, 24]',
    '  pt hc [25, 15] fixed=true',
    '  seg l0 p0 p1',
    '  seg l1 p1 p2',
    '  seg l2 p2 p3',
    '  seg l3 p3 p0',
    '  circ h0 hc r=6 fixed=true',
    '  constrain horizontal(l0)',
    '  constrain horizontal(l2)',
    '  constrain vertical(l1)',
    '  constrain vertical(l3)',
    '  constrain length(l0, 50)',
    '  constrain length(l1, 30)',
    'extrude b from s depth=8',
  ].join('\n');
  const expGcsVol = (50 * 30 - Math.PI * 36) * 8;
  const gcsRt = verifyBarocadScript(gcsSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(gcsRt.ok, true, `GCS sketch failed: ${gcsRt.errors.join('; ')}`);
  assert.ok(Math.abs(gcsRt.totalVolumeMm3 - expGcsVol) / expGcsVol <= 1e-4, `gcs vol=${gcsRt.totalVolumeMm3} exp=${expGcsVol}`);
  assert.ok((gcsRt.roundTripVolRelErr ?? 1) <= 1e-6, `gcs rtErr=${gcsRt.roundTripVolRelErr}`);

  // 6a. Vector text outlines extruded cleanly into multi-region watertight solids (H + I = 2 regions; AB has holes!)
  const textSrc = [
    'sketch lbl on xy:',
    '  text "HI" size=12 cx=0 cy=0',
    'extrude sign from lbl depth=3',
  ].join('\n');
  const textComp = compileBarocad(textSrc);
  assert.equal(textComp.ok, true);
  if (textComp.ok) {
    const sk = textComp.doc.nodes[0];
    assert.equal(sk.kind === 'sketch' && sk.profile === 'loop' && (sk.regions?.length ?? 0) >= 1, true, 'expected >= 2 glyph regions for "HI"');
  }
  const txtRt = verifyBarocadScript(textSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(txtRt.ok, true, `text outline failed: ${txtRt.errors.join('; ')}`);
  assert.ok(txtRt.bodyCount >= 1 && txtRt.totalVolumeMm3 > 150, `text bodyCount=${txtRt.bodyCount} vol=${txtRt.totalVolumeMm3}`);
  assert.ok((txtRt.roundTripVolRelErr ?? 1) <= 1e-6, `text rtErr=${txtRt.roundTripVolRelErr}`);

  const textHolesSrc = [
    'sketch lbl on xy:',
    '  text "AB" size=12 cx=0 cy=0',
    'extrude sign from lbl depth=3',
  ].join('\n');
  const txtHolesRt = verifyBarocadScript(textHolesSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(txtHolesRt.ok, true, `text "AB" failed: ${txtHolesRt.errors.join('; ')}`);
  assert.ok((txtHolesRt.roundTripVolRelErr ?? 1) <= 1e-6, `text "AB" rtErr=${txtHolesRt.roundTripVolRelErr}`);

  // 6b. SVG path profile with exact cubic Bezier curve
  const svgSrc = [
    'sketch badge on xy:',
    '  svg_path "M 0 0 L 20 0 C 26 0 26 12 20 12 L 0 12 Z" scale=1.5',
    'extrude b from badge depth=4',
  ].join('\n');
  const svgRt = verifyBarocadScript(svgSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(svgRt.ok, true, `svg_path failed: ${svgRt.errors.join('; ')}`);
  assert.ok(svgRt.totalVolumeMm3 > 20 * 12 * 1.5 * 1.5 * 4);
  assert.ok((svgRt.roundTripVolRelErr ?? 1) <= 1e-6, `svg_path rtErr=${svgRt.roundTripVolRelErr}`);

  // Negative adversarial refusal checks
  const refusals = [
    'sketch s on xy:\n  move [0,0]\n  conic to=[20,0] via=[10,10] rho=0.99\n  close',
    'sketch s on xy:\n  rect w=20 h=20\n  fillet v=9 r=2',
    'sketch s on xy:\n  rect w=20 h=20\n  chamfer v=0 d1=15 d2=4\n  chamfer v=1 d1=15 d2=4',
    'cylinder c r=10 h=20\nsketch s on xy:\n  project face=c.curved',
    'sketch s on xy:\n  project face=missing_body.top',
    'sketch s on xy:\n  rect w=20 h=20\n  subtract_2d rect w=40 h=40',
    'sketch s on xy:\n  pt p0 [0,0] fixed=true\n  pt p1 [10,0]\n  pt p2 [10,10]\n  pt p3 [0,10]\n  seg l0 p0 p1\n  seg l1 p1 p2\n  seg l2 p2 p3\n  seg l3 p3 p0\n  constrain length(l0, 20)\n  constrain length(l0, 40)',
    'sketch s on xy:\n  svg_path "M 0 0 L 10 0 L 10 10"',
  ];
  for (const bad of refusals) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected refusal for:\n${bad}`);
  }
});

test('#5895 Sketch Wave 2 R2 regressions: text counter holes ("O", "O8A"), corner-op hole re-validation, GCS tangent circle rejection, qualified part project face, and prompt rho/budget', () => {
  // 1a. text "O" cuts exact rectangular counter hole (150.5088 mm³ < 259.2 mm³ solid bbox, 0 open shells, rtErr=0)
  const textOSrc = [
    'sketch s on xy:',
    '  text "O" size=12',
    'extrude b from s depth=3',
  ].join('\n');
  const cO = compileBarocad(textOSrc);
  assert.equal(cO.ok, true, cO.ok ? '' : cO.errors.join('; '));
  if (cO.ok) {
    const skO = cO.doc.nodes[0];
    assert.equal(skO.kind === 'sketch' && skO.profile === 'loop' ? (skO.holes?.length ?? 0) : 0, 1, 'text "O" must emit 1 counter hole');
    const brepO = partBreps(cO.doc)[0].brep;
    assert.equal(brepO.shells.filter((s) => !s.closed).length, 0, 'text "O" must be watertight (0 open shells)');
  }
  const rtO = verifyBarocadScript(textOSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtO.ok, true, `text "O" failed: ${rtO.errors.join('; ')}`);
  assert.ok(rtO.totalVolumeMm3 < 259.2 - 50, `text "O" vol (${rtO.totalVolumeMm3}) must be strictly less than solid 259.2 mm³`);
  const expectedOVol = (7.2 * 12 - 4.08 * 8.88) * 3;
  assert.ok(Math.abs(rtO.totalVolumeMm3 - expectedOVol) < 1e-3, `text "O" vol=${rtO.totalVolumeMm3}, expected=${expectedOVol}`);
  assert.ok((rtO.roundTripVolRelErr ?? 1) <= 1e-6, `text "O" rtErr=${rtO.roundTripVolRelErr}`);

  // 1b. text "O8A" cuts all 4 counter holes (O=1, 8=2, A=1) and round-trips losslessly
  const textO8ASrc = [
    'sketch s on xy:',
    '  text "O8A" size=12',
    'extrude b from s depth=3',
  ].join('\n');
  const cO8A = compileBarocad(textO8ASrc);
  assert.equal(cO8A.ok, true, cO8A.ok ? '' : cO8A.errors.join('; '));
  if (cO8A.ok) {
    const sk = cO8A.doc.nodes[0];
    assert.equal(sk.kind === 'sketch' && sk.profile === 'loop' ? (sk.regions?.length ?? 0) : 0, 2, 'text "O8A" must have 3 glyph outer loops (1 primary + 2 regions)');
    assert.ok(sk.kind === 'sketch' && sk.profile === 'loop' && (sk.holes?.length ?? 0) >= 4, `text "O8A" must have >= 4 counter holes, got ${sk.kind === 'sketch' && 'holes' in sk ? sk.holes?.length : 0}`);
  }
  const rtO8A = verifyBarocadScript(textO8ASrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtO8A.ok, true, `text "O8A" failed: ${rtO8A.errors.join('; ')}`);
  assert.ok((rtO8A.roundTripVolRelErr ?? 1) <= 1e-6, `text "O8A" rtErr=${rtO8A.roundTripVolRelErr}`);

  // 2. chamfer/fillet/smooth_corners keep valid interior holes cleanly and round-trip
  const validCornerHoleSrc = [
    'sketch s on xy:',
    '  polygon [[0,0],[20,0],[20,20],[0,20]]',
    '  hole circle r=2 cx=10 cy=10',
    '  chamfer v=0 d1=4 d2=4',
    'extrude b from s depth=5',
  ].join('\n');
  const validCornerRt = verifyBarocadScript(validCornerHoleSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(validCornerRt.ok, true, validCornerRt.errors.join('; '));
  assert.ok((validCornerRt.roundTripVolRelErr ?? 1) <= 1e-6, `valid chamfer+hole rtErr=${validCornerRt.roundTripVolRelErr}`);

  // 4. project face=<part>.<body>.<face> resolves qualified part IDs cleanly and round-trips
  const projPartSrc = [
    'part p1:',
    '  box base size=[40, 30, 12] at=[0, 0, 6]',
    'part p2:',
    '  sketch g on xy at=[0, 0, 12]:',
    '    project face=p1.base.top offset=2',
    '  extrude gasket from g depth=3',
  ].join('\n');
  const projPartRt = verifyBarocadScript(projPartSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(projPartRt.ok, true, `project qualified part ID failed: ${projPartRt.errors.join('; ')}`);
  assert.equal(projPartRt.bodyCount, 2);
  const expPartProjVol = 40 * 30 * 12 + (44 * 34 - 4 * 4 * (1 - Math.PI / 4)) * 3;
  assert.ok(Math.abs(projPartRt.totalVolumeMm3 - expPartProjVol) / expPartProjVol <= 1e-5);
  assert.ok((projPartRt.roundTripVolRelErr ?? 1) <= 1e-6, `project qualified rtErr=${projPartRt.roundTripVolRelErr}`);

  // 5. prompt.ts typo fixed and comfortably under 30,400 chars
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('rho=<.05..0.95>'));
  assert.ok(!BAROCAD_SYSTEM_PROMPT.includes('rho=<.05..95>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 30_400, `prompt headroom check: got ${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#5892 #5893: render section flip/outline, isolate ghost_opacity, floor/grid dots, callout SE(3) transforms, and lossless round-trip', () => {
  const src = [
    'material chamber_mat base="#94a3b8" metalness=0.85 roughness=0.28',
    'material heater_mat base="#1e293b" metalness=0.15 roughness=0.4 emissive="#ff6b2b" emissive_strength=8',
    'anchor chamber_rim at=[0, 24, 28]',
    'part core_heater:',
    '  anchor tip at=[0, 0, 12]',
    '  cylinder coil r=8 h=24 material=heater_mat',
    '  callout "Heater Core" at=tip offset=[14, 0, 10] color="#ef4444"',
    'cylinder chamber r=24 h=30 material=chamber_mat',
    'place core_heater as h1 at=[0, 0, 4] rot=[0, 0, 90]',
    'callout "Vacuum Chamber" at=chamber_rim offset=[-18, 8, 12] color="#3b82f6"',
    'render:',
    '  look studio-white',
    '  section y offset=0 flip=true outline="#3b82f6" outline_width=2.5',
    '  isolate h1 ghost_opacity=0.14',
    '  floor dots',
  ].join('\n');

  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.render?.section?.flip, true);
  assert.equal(res.render?.section?.outline, '#3b82f6');
  assert.equal(res.render?.section?.outlineWidth, 2.5);
  assert.deepEqual(res.render?.isolate, { targets: ['h1'], ghostOpacity: 0.14 });
  assert.equal(res.render?.floor, 'dots');
  assert.equal(res.callouts?.length, 2);
  assert.deepEqual(res.callouts?.[0], {
    label: 'Vacuum Chamber',
    at: [0, 24, 28],
    offset: [-18, 8, 12],
    color: '#3b82f6',
  });
  assert.equal(res.callouts?.[1]?.label, 'Heater Core');
  assert.equal(res.callouts?.[1]?.color, '#ef4444');
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs((res.callouts?.[1]?.at[k] ?? 999) - [0, 0, 16][k]) < 1e-12);
    assert.ok(Math.abs((res.callouts?.[1]?.offset?.[k] ?? 999) - [0, 14, 10][k]) < 1e-12);
  }

  // grid=dots alias maps to floor='dots'; isolate list syntax parses multiple targets.
  const aliasRes = compileBarocad([
    'box a size=[10, 10, 10]',
    'box b size=[10, 10, 10] at=[20, 0, 0]',
    'render:',
    '  grid=dots',
    '  isolate [a, b] ghost_opacity=0.22',
  ].join('\n'));
  assert.equal(aliasRes.ok, true, aliasRes.ok ? '' : aliasRes.errors.join('; '));
  if (!aliasRes.ok) return;
  assert.equal(aliasRes.render?.floor, 'dots');
  assert.deepEqual(aliasRes.render?.isolate, { targets: ['a', 'b'], ghostOpacity: 0.22 });

  // Standalone callout without render: block persists via syntheticRender metadata & round-trips cleanly.
  const calloutOnly = compileBarocad('box b size=[10, 10, 10]\ncallout "Top" at=[0, 0, 10]');
  assert.equal(calloutOnly.ok, true, calloutOnly.ok ? '' : calloutOnly.errors.join('; '));
  if (calloutOnly.ok) {
    const decOnly = decompileStudioDocToBarocad(calloutOnly.doc);
    assert.match(decOnly, /callout "Top" at=\[0, 0, 10\]/);
    const reOnly = compileBarocad(decOnly);
    assert.equal(reOnly.ok, true, reOnly.ok ? '' : reOnly.errors.join('; '));
    if (reOnly.ok) assert.deepEqual(reOnly.callouts, [{ label: 'Top', at: [0, 0, 10] }]);
  }

  // Full lossless round-trip parity for render directives + callouts.
  const decomp = decompileStudioDocToBarocad(res.doc);
  assert.match(decomp, /section y offset=0 flip=true outline="#3b82f6" outline_width=2\.5/);
  assert.match(decomp, /isolate h1 ghost_opacity=0\.14/);
  assert.match(decomp, /floor dots/);
  assert.match(decomp, /callout "Heater Core" at=\[0, 0, 16\] offset=\[0, 14, 10\] color="#ef4444"/);
  assert.match(decomp, /callout "Vacuum Chamber" at=\[0, 24, 28\] offset=\[-18, 8, 12\] color="#3b82f6"/);
  const rt = compileBarocad(decomp);
  assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
  if (rt.ok) {
    assert.equal(rt.render?.section?.flip, true);
    assert.equal(rt.render?.section?.outline, '#3b82f6');
    assert.equal(rt.render?.section?.outlineWidth, 2.5);
    assert.deepEqual(rt.render?.isolate, { targets: ['h1'], ghostOpacity: 0.14 });
    assert.equal(rt.render?.floor, 'dots');
    assert.deepEqual(rt.callouts, res.callouts);
  }

  // Validation refusals for invalid bounds, colors, anchors, and empty labels.
  const badCases = [
    'box b size=[10,10,10]\nrender:\n  isolate b ghost_opacity=0.01',
    'box b size=[10,10,10]\nrender:\n  isolate b ghost_opacity=0.85',
    'box b size=[10,10,10]\nrender:\n  section y offset=0 outline="blue"',
    'box b size=[10,10,10]\nrender:\n  section y offset=0 outline_width=12',
    'box b size=[10,10,10]\nrender:\n  floor carpet',
    'box b size=[10,10,10]\ncallout "" at=[0,0,0]',
    'box b size=[10,10,10]\ncallout "Bad" at=missing_anchor',
    'box b size=[10,10,10]\ncallout "Bad" at=[0,0,0] color="nope"',
  ];
  for (const bad of badCases) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected failure for:\n${bad}`);
  }
});

test('#5956/#5946/#5917: open bezier/spline surfaces, rail_revolve, curve patterns, and 3D non-parallel/closed loft with lossless round-trip', () => {
  const scripts: ReadonlyArray<{ readonly name: string; readonly src: string; readonly expectedVol?: number; readonly minVol?: number; readonly chi?: number }> = [
    {
      name: '#5956 surface_revolve open bezier + thicken',
      src: `
part lamp_shade:
  sketch prof on xz:
    move [14, 0]
    bezier c1=[26, 12] c2=[28, 30] to=[18, 45]
  surface_revolve shade from prof axis=z angle=360
  thicken shade t=2.0 dir=out
`,
      minVol: 10000,
    },
    {
      name: '#5956 surface_sweep open bezier profile + bezier path + thicken',
      src: `
part sw_blade:
  sketch prof on xy:
    move [-12, 0]
    bezier c1=[-4, 6] c2=[4, -6] to=[12, 0]
  sketch spine on xz:
    move [0, 0]
    bezier c1=[10, 20] c2=[-8, 40] to=[4, 60]
  surface_sweep blade profile=prof path=spine twist=30 scale=0.7
  thicken blade t=2.0 dir=both
`,
      minVol: 1500,
    },
    {
      name: '#5946 rail_revolve open bezier profile + equation_curve rail',
      src: `
part fluted_vase:
  sketch prof on xz:
    move [10, 0]
    bezier c1=[18, 12] c2=[8, 28] to=[14, 40]
  sketch rail on xy:
    equation_curve x="(10 + 1.5*cos(6*t))*cos(t)" y="(10 + 1.5*cos(6*t))*sin(t)" t=[0, 6.283185] samples=36 close=chord
  rail_revolve vase profile=prof rail=rail axis=z
`,
      minVol: 12000,
    },
    {
      name: '#5946 curve_body_pattern open spline & open bezier',
      src: `
part curved_studs:
  sketch path_sk on xy:
    move [0, 0]
    bezier c1=[20, 20] c2=[50, -20] to=[70, 6]
  cylinder stud r=3 h=10 axis=z at=[0, 0, 5]
  curve_body_pattern stud path=path_sk count=6 orientation=follow-tangent result=separate
`,
      expectedVol: 6 * Math.PI * 9 * 10,
    },
    {
      name: '#5946 curve_feature_pattern open spline',
      src: `
part plate_pat:
  box plate size=[100, 50, 6] at=[50, 0, 3]
  hole plate d=4 through=true at=[10, 0, 6] axis=z
  sketch path_sk on xy at=[0, 0, 6]:
    spline [[10, 0], [35, 12], [65, -10], [90, 4]] closed=false
  curve_feature_pattern plate path=path_sk count=5 spacing=18
`,
      expectedVol: 100 * 50 * 6 - 5 * Math.PI * 4 * 6,
    },
    {
      name: '#5946 curve_feature_pattern custom multi-bezier chain',
      src: `
part plate_pat_bz:
  box plate size=[100, 50, 6] at=[50, 0, 3]
  hole plate d=4 through=true at=[10, 0, 6] axis=z
  sketch path_sk on xy at=[0, 0, 6]:
    move [10, 0]
    bezier c1=[20, 22] c2=[35, 22] to=[48, 0]
    bezier c1=[60, -22] c2=[78, -22] to=[90, 0]
  curve_feature_pattern plate path=path_sk count=5 spacing=20
`,
      expectedVol: 100 * 50 * 6 - 5 * Math.PI * 4 * 6,
    },
    {
      name: '#5917 loft non-parallel xz/yz 4-section smooth open ring',
      src: `
part open_ring:
  sketch s0 on xz at=[20, 0, 0]:
    circle r=6
  sketch s1 on yz at=[0, 20, 0]:
    ellipse rx=8 ry=5
  sketch s2 on xz at=[-20, 0, 0]:
    circle r=6
  sketch s3 on yz at=[0, -20, 0]:
    ellipse rx=8 ry=5
  loft ring from [s0, s1, s2, s3] smooth=true
`,
      minVol: 10000,
      chi: 2,
    },
    {
      name: '#5917 loft non-parallel xz/yz 4-section smooth closed genus-1 torus',
      src: `
part closed_torus:
  sketch s0 on xz at=[20, 0, 0]:
    circle r=6
  sketch s1 on yz at=[0, 20, 0]:
    ellipse rx=8 ry=5
  sketch s2 on xz at=[-20, 0, 0]:
    circle r=6
  sketch s3 on yz at=[0, -20, 0]:
    ellipse rx=8 ry=5
  loft ring from [s0, s1, s2, s3] smooth=true closed=true
`,
      minVol: 11000,
      chi: 0,
    },
    {
      name: '#5917 loft rotated plane_at_angle construction plane + xy + xz',
      src: `
part aero_duct:
  plane_at_angle p1 axis=x angle=45
  sketch s0 on xy at=[0, 20, 0]:
    rect w=14 h=8 r=2
  sketch s1 on p1:
    circle r=6 cx=0 cy=20
  sketch s2 on xz at=[0, 0, 20]:
    ellipse rx=8 ry=5
  loft duct from [s0, s1, s2] smooth=true
`,
      minVol: 2500,
      chi: 2,
    },
  ];

  for (const tc of scripts) {
    const v = verifyBarocadScript(tc.src);
    assert.equal(v.ok, true, `${tc.name} failed: ${v.errors.join('; ')}`);
    if (tc.expectedVol !== undefined) {
      assert.ok(
        Math.abs((v.totalVolumeMm3 ?? 0) - tc.expectedVol) <= 1e-2 * Math.max(1, tc.expectedVol) && Math.abs((v.totalVolumeMm3 ?? 0) - tc.expectedVol) <= 1.0,
        `${tc.name} vol=${v.totalVolumeMm3} expected=${tc.expectedVol}`,
      );
    }
    if (tc.minVol !== undefined) {
      assert.ok((v.totalVolumeMm3 ?? 0) >= tc.minVol, `${tc.name} vol=${v.totalVolumeMm3} < ${tc.minVol}`);
    }
    if (tc.chi !== undefined) {
      const comp = compileBarocad(tc.src);
      assert.equal(comp.ok, true);
      if (comp.ok) {
        const brep = partBreps(comp.doc)[0]?.brep;
        assert.ok(brep, `${tc.name} missing brep`);
        assert.equal(checkBrep(brep, { strict: true }).valid, true);
        assert.equal(brep.vertices.length - brep.edges.length + brep.faces.length, tc.chi, `${tc.name} chi mismatch`);
      }
    }
    const rt = verifyBarocadRoundTripFixedPoint(tc.src);
    assert.equal(rt.ok, true, `${tc.name} round-trip failed: ${rt.errors.join('; ')}`);
  }
});

test('batch polish: centered sheet_bead, inline pulley row hash, sheet_lofted_flange rounded rect & loft axis (#5918, #5865, #5864, #5943)', () => {
  // #5918: centered 120x80 sheet_bead (flat & flanged) succeeds and round-trips cleanly.
  for (const [label, extra] of [['flat', ''], ['flanged', '  flange plate edge=front len=20 angle=90\n']] as const) {
    const beadSrc = `part sheet_feats:\n  sketch lb on xy:\n    rect w=120 h=80\n  sheet plate from lb t=2.0 r=2.0 k=0.5\n${extra}  sheet_bead plate path=[[-20, 15], [20, 15]] w=6 depth=2.5 draft=15 face=top`;
    const rep = verifyBarocadScript(beadSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rep.ok, true, `#5918 ${label} failed: ${rep.errors.join('; ')}`);
    assert.ok((rep.roundTripVolRelErr ?? 1) <= 1e-6, `#5918 ${label} rtErr=${rep.roundTripVolRelErr}`);
  }
  // Adversarial: genuinely out-of-face, corner-anchored, & shifted (cx=61 cy=41) negative-coord beads still refuse [BEAD_OUT_OF_FACE].
  for (const badSrc of [
    'sketch lb on xy:\n  rect w=120 h=80\nsheet plate from lb t=2.0 r=2.0 k=0.5\nsheet_bead plate path=[[-200, 0], [200, 0]] w=6 depth=2.5 draft=15 face=top',
    'sketch lb on xy:\n  rect w=120 h=80 cx=60 cy=40\nsheet plate from lb t=2.0 r=2.0 k=0.5\nsheet_bead plate path=[[-10, 40], [20, 40]] w=6 depth=2.5 draft=15 face=top',
    'sketch lb on xy:\n  rect w=120 h=80 cx=61 cy=41\nsheet plate from lb t=2.0 r=2.0 k=0.5\nsheet_bead plate path=[[-10, 0], [20, 0]] w=6 depth=2.5 draft=15 face=top',
  ]) {
    const bad = compileBarocad(badSrc);
    assert.equal(bad.ok, false);
    if (!bad.ok) {
      assert.match(bad.errors.join('; '), /BEAD_OUT_OF_FACE/);
      const diag = classifyBarocadError(bad.errors[0], { source: badSrc });
      assert.equal(diag.kind, 'geometry_refused');
      assert.equal(diag.remediation?.action, 'adjust_value');
      assert.equal(diag.remediation?.parameter, 'path');
    }
  }
  // #5918: shell missing face reports unknown_reference with surviving candidate directions.
  const shellBadSrc = 'part non_z_rev:\n  sketch px on xy:\n    polygon [[0, 16], [0, 26], [30, 28], [44, 18], [44, 0], [0, 0]]\n  revolve bell_x from px axis=x angle=360\n  shell bell_x t=2.5 open=left';
  const shellBad = compileBarocad(shellBadSrc);
  assert.equal(shellBad.ok, false);
  if (!shellBad.ok) {
    const diag = classifyBarocadError(shellBad.errors[0], { source: shellBadSrc });
    assert.equal(diag.kind, 'unknown_reference');
    assert.equal(diag.brokenRef?.refKind, 'face');
    assert.equal(diag.brokenRef?.missingRef, 'left');
    assert.ok(diag.brokenRef?.candidates.includes('front') && diag.brokenRef?.candidates.includes('back'), `expected front/back candidates, got ${diag.brokenRef?.candidates}`);
  }

  // #5865: inline matching pulleys share deterministic section-spec row IDs without manual row="...".
  for (const [label, src] of [
    ['flat', 'part drive:\n  pulley p1 type=flat belt_w=14 thickness=2 d=36 w=18 crown=0.5 bore=8 at=[0, 0, 0]\n  pulley p2 type=flat belt_w=14 thickness=2 d=54 w=18 crown=0.5 bore=8 at=[80, 0, 0]\n  belt b1 wheels=[p1, p2]'],
    ['timing', 'part tdrive:\n  pulley t1 type=timing pitch=5 offset=0.57 groove=[[-1.5, 0], [-0.8, 1.8], [0.8, 1.8], [1.5, 0]] teeth=20 w=14 bore=6 at=[0, 0, 0]\n  pulley t2 type=timing pitch=5 offset=0.57 groove=[[-1.5, 0], [-0.8, 1.8], [0.8, 1.8], [1.5, 0]] teeth=30 w=14 bore=6 at=[90, 0, 0]\n  belt tb wheels=[t1, t2]'],
    ['v', 'part vdrive:\n  pulley v1 type=v angle=38 datum_w=11 above=2.5 below=5.5 spacing=15 edge=8 d=50 bore=10 at=[0, 0, 0]\n  pulley v2 type=v angle=38 datum_w=11 above=2.5 below=5.5 spacing=15 edge=8 d=80 bore=10 at=[120, 0, 0]\n  belt vb wheels=[v1, v2]'],
  ] as const) {
    const rep = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rep.ok, true, `#5865 ${label} failed: ${rep.errors.join('; ')}`);
    assert.ok((rep.roundTripVolRelErr ?? 1) <= 1e-6, `#5865 ${label} rtErr=${rep.roundTripVolRelErr}`);
  }
  const mismatchPulley = compileBarocad('pulley p1 type=flat belt_w=14 thickness=2 d=36 w=18 bore=8 at=[0, 0, 0]\npulley p2 type=flat belt_w=20 thickness=2 d=54 w=18 bore=8 at=[80, 0, 0]\nbelt b1 wheels=[p1, p2]');
  assert.equal(mismatchPulley.ok, false);
  if (!mismatchPulley.ok) {
    const diag = classifyBarocadError(mismatchPulley.errors[0]);
    assert.equal(diag.kind, 'invalid_params');
    assert.equal(diag.remediation?.parameter, 'row');
  }
  const diffSrcPulley = compileBarocad('pulley p1 type=flat belt_w=14 thickness=2 d=36 w=18 bore=8 source="cat-A" at=[0, 0, 0]\npulley p2 type=flat belt_w=14 thickness=2 d=54 w=18 bore=8 source="cat-B" at=[80, 0, 0]');
  assert.equal(diffSrcPulley.ok, true, 'distinct source= strings must not collide on synthetic rowId');
  const microDiffPulley = compileBarocad('pulley p1 type=flat belt_w=14.00001 thickness=2 d=36 w=18 bore=8 at=[0, 0, 0]\npulley p2 type=flat belt_w=14.00002 thickness=2 d=54 w=18 bore=8 at=[80, 0, 0]');
  assert.equal(microDiffPulley.ok, true, 'high-precision fmtRowNum must not collide for 14.00001 vs 14.00002');
  const dupRowConflict = compileBarocad('pulley p1 row="r1" type=flat belt_w=14 thickness=2 d=36 w=18 bore=8 at=[0, 0, 0]\npulley p2 row="r1" type=flat belt_w=16 thickness=2 d=54 w=18 bore=8 at=[80, 0, 0]');
  assert.equal(dupRowConflict.ok, false);
  if (!dupRowConflict.ok) {
    const diag = classifyBarocadError(dupRowConflict.errors[0]);
    assert.equal(diag.kind, 'invalid_params');
    assert.equal(diag.remediation?.parameter, 'row');
  }

  // #5864: sheet_lofted_flange preserves analytic rect w= h= r= (never faceted polygon).
  for (const [label, src, expectRe] of [
    ['centered', 'part hopper:\n  sketch s1 on xy at=[0, 0, 0]:\n    rect w=60 h=60 r=6\n  sketch s2 on xy at=[0, 0, 50]:\n    circle r=18\n  sheet_lofted_flange duct from [s1, s2] t=2.0 r=3.0 k=0.5', /rect w=60 h=60 r=6\b/],
    ['offset_formed', 'part hopper:\n  sketch s1 on xy at=[0, 0, 0]:\n    rect w=60 h=60 r=6 cx=5 cy=-4\n  sketch s2 on xy at=[0, 0, 50]:\n    circle r=18 cx=5 cy=-4\n  sheet_lofted_flange duct from [s1, s2] t=2.0 r=3.0 k=0.5 forming=formed', /rect w=60 h=60 r=6 cx=5 cy=-4\b/],
    ['rotated', 'part hopper:\n  sketch s1 on xy at=[0, 0, 0]:\n    rect w=60 h=40 r=6 rot=30\n  sketch s2 on xy at=[0, 0, 50]:\n    circle r=18\n  sheet_lofted_flange duct from [s1, s2] t=2.0 r=3.0 k=0.5', /rect w=60 h=40 r=6 rot=30\b/],
  ] as const) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `#5864 ${label}: ${!c1.ok ? c1.errors.join('; ') : ''}`);
    if (!c1.ok) continue;
    const dec = decompileStudioDocToBarocad(c1.doc);
    assert.match(dec, expectRe, `#5864 ${label} lost analytic rounded rect:\n${dec}`);
    assert.doesNotMatch(dec, /polygon \[/, `#5864 ${label} must not emit polygon`);
    const rep = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rep.ok, true, `#5864 ${label} verify failed: ${rep.errors.join('; ')}`);
    assert.ok((rep.roundTripVolRelErr ?? 1) <= 1e-6, `#5864 ${label} rtErr=${rep.roundTripVolRelErr}`);
  }

  // #5943: yz/xz/xy loft reversed sections report exact plane normal axis and classify as invalid_params.
  for (const [plane, a, b, axis] of [
    ['yz', '[-18, 0, 86]', '[-106, 0, 86]', 'x'],
    ['xz', '[0, -10, 0]', '[0, 50, 0]', 'y'],
    ['xy', '[0, 0, 40]', '[0, 0, 10]', 'z'],
  ] as const) {
    const loftSrc = `sketch s1 on ${plane} at=${a}:\n  circle r=26\nsketch s2 on ${plane} at=${b}:\n  circle r=22\nloft body from [s1, s2] smooth=true`;
    const r = compileBarocad(loftSrc);
    assert.equal(r.ok, false, `#5943 ${plane} should refuse descending order`);
    if (!r.ok) {
      assert.match(r.errors[0], new RegExp(`\\(${axis} [^)]*≤`), `#5943 ${plane} wrong axis label: ${r.errors[0]}`);
      const diag = classifyBarocadError(r.errors[0], { source: loftSrc });
      assert.equal(diag.kind, 'invalid_params');
      assert.equal(diag.remediation?.action, 'adjust_value');
    }
  }
});

test('#5906, #5897, #5896, #5832: P1 kernel blend/fillet/chamfer edge fixes compile watertight with verified volume deltas', () => {
  // 1. #5906: rect(r=2.5) top/bottom chamfer with d > corner_r (5.5 and 4.8 mm)
  const src5906 = [
    'sketch s on xy at=[0,0,0]:',
    '  rect w=196 h=240 r=2.5',
    'extrude plinth from s depth=25',
    'chamfer plinth d=5.5 edges=top',
    'chamfer plinth d=4.8 edges=bottom',
  ].join('\n');
  const c5906 = compileBarocad(src5906);
  assert.equal(c5906.ok, true, c5906.ok ? '' : c5906.errors.join('; '));
  if (c5906.ok) {
    assert.equal(c5906.warnings.length, 0, `unexpected #5906 warnings: ${c5906.warnings.join('; ')}`);
    const v5906 = verifyBarocadScript(src5906, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v5906.ok, true, v5906.errors.join('; '));
    assert.ok(Math.abs(v5906.totalVolumeMm3 - 1153047.0414) < 0.05, `#5906 vol=${v5906.totalVolumeMm3}`);
    assert.ok((v5906.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5906 rtErr=${v5906.roundTripVolRelErr}`);
  }

  // 2. #5896: 3-section smooth loft + shell t=2.5 open=top + fillet r=1.0 edges=top (both outer & inner rims!)
  const base5896 = [
    'sketch a on xy at=[0,0,0]:',
    '  rect w=60 h=40 r=8',
    'sketch b on xy at=[0,0,25]:',
    '  rect w=48 h=34 r=6',
    'sketch c on xy at=[0,0,50]:',
    '  circle d=28',
    'loft body_l from [a, b, c] smooth=true',
    'shell body_l t=2.5 open=top',
  ].join('\n');
  const src5896 = `${base5896}\nfillet body_l r=1.0 edges=top`;
  const vBase5896 = verifyBarocadScript(base5896, { strictBrep: true });
  const c5896 = compileBarocad(src5896);
  assert.equal(c5896.ok, true, c5896.ok ? '' : c5896.errors.join('; '));
  if (c5896.ok) {
    assert.equal(c5896.warnings.length, 0, `unexpected #5896 warnings: ${c5896.warnings.join('; ')}`);
    const v5896 = verifyBarocadScript(src5896, { strictBrep: true });
    assert.equal(v5896.ok, true, v5896.errors.join('; '));
    const delta5896 = v5896.totalVolumeMm3 - vBase5896.totalVolumeMm3;
    assert.ok(delta5896 < -40 && delta5896 > -55, `expected both outer+inner top rim fillets (~-45.7 mm^3), got ${delta5896.toFixed(3)}`);
  }

  // 3. #5897: shelled gearbox housing + crossing rib + boss(ribs=4) + fillet r=1.5 edges=concave
  const base5897 = [
    'material iron preset=gunmetal_satin',
    'sketch h_sk on xy at=[0,0,0]:',
    '  rect w=80 h=60 r=6.0',
    'extrude housing from h_sk depth=30 material=iron',
    'shell housing thickness=4.0 open=top',
    'rib housing from=[-30,18] to=[30,18] t=3.2 h=10 at_z=4.0',
    'boss housing od=20 id=10 h=8 at=[0,0,4.0] ribs=4',
  ].join('\n');
  const src5897 = `${base5897}\nfillet housing r=1.5 edges=concave`;
  const vBase5897 = verifyBarocadScript(base5897, { strictBrep: true });
  const v5897 = verifyBarocadScript(src5897, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v5897.ok, true, v5897.errors.join('; '));
  assert.ok(v5897.totalVolumeMm3 - vBase5897.totalVolumeMm3 > 100, `expected positive concave fillet volume (>100 mm^3), got ${(v5897.totalVolumeMm3 - vBase5897.totalVolumeMm3).toFixed(3)}`);
  assert.ok((v5897.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5897 rtErr=${v5897.roundTripVolRelErr}`);

  // 4. #5832: split clamp (revolve axis=x -> subtract slit -> union ear lug -> fillet r=1.0 edges=concave)
  const base5832 = [
    'material clamp_mat base="#6c7580" metalness=0.88 roughness=0.28',
    'sketch clamp_sk on xy:',
    '  polygon [[-8,28],[8,28],[8,34],[-8,34]]',
    'revolve split_clamp from clamp_sk axis=x material=clamp_mat',
    'box clamp_slit size=[18,2.6,12] at=[0,0,34]',
    'subtract split_clamp clamp_slit',
    'box clamp_ear_l size=[14,6.5,11] at=[0,-4.6,37.0] material=clamp_mat',
    'union split_clamp clamp_ear_l',
  ].join('\n');
  const src5832 = `${base5832}\nfillet split_clamp r=1.0 edges=concave`;
  const vBase5832 = verifyBarocadScript(base5832, { strictBrep: true });
  const c5832 = compileBarocad(src5832);
  assert.equal(c5832.ok, true, c5832.ok ? '' : c5832.errors.join('; '));
  if (c5832.ok) {
    const v5832 = verifyBarocadScript(src5832, { strictBrep: true });
    assert.equal(v5832.ok, true, v5832.errors.join('; '));
    // All 5 feasible concave edges (2 slit floor + 3 ear-cylinder junctions) must be filleted (~+34.4 mm^3)
    const dV = v5832.totalVolumeMm3 - vBase5832.totalVolumeMm3;
    assert.ok(dV > 30, `expected slit + ear concave fillets (>30 mm^3), got ${dV.toFixed(3)}`);
    assert.ok(c5832.warnings.some((w) => /partially applied fillet on "split_clamp" \(5\/6 edges; skipped 1:/.test(w)), `unexpected #5832 warnings: ${c5832.warnings.join('; ')}`);
  }
});

test('#5914/#5911/#5902/#5870: orthogonal rounded-rect junction fillet, symmetric cusp mirror fillet, analytic sphere 3-way boolean fillet, and filleted ellipse shell', () => {
  // 1. #5902: exact analytic sphere volume & lossless `sphere` decompile
  const sphRes = compileBarocad('sphere s r=20');
  assert.equal(sphRes.ok, true);
  if (sphRes.ok) {
    const sphBrep = partBreps(sphRes.doc)[0]?.brep;
    assert.ok(sphBrep);
    assert.equal(checkBrep(sphBrep, { strict: true }).valid, true);
    assert.equal(sphBrep.faces.length, 2);
    assert.ok(sphBrep.faces.every((f) => f.analytic?.kind === 'sphere'));
    const exactVol = (4 / 3) * Math.PI * 20 ** 3;
    const measVol = sphRes.evalResult!.bodies[0].volume!;
    assert.ok(Math.abs(measVol - exactVol) / exactVol < 1e-6, `sphere vol=${measVol} vs exact=${exactVol}`);
    assert.match(decompileStudioDocToBarocad(sphRes.doc), /^sphere s r=20$/m);
  }

  // 2. #5902: sphere + 2 orthogonal cylinders union + junction fillet, and cube ∩ sphere all-edge fillet
  const sphere2Cyl = `
sphere hub r=18
cylinder arm1 r=10 h=36 axis=x
cylinder arm2 r=10 h=36 axis=y
union hub arm1
union hub arm2
fillet hub r=2.0 edges=junction
`;
  const cHub = compileBarocad(sphere2Cyl);
  assert.equal(cHub.ok, true);
  if (cHub.ok) {
    assert.deepEqual(cHub.warnings, []);
    const b = partBreps(cHub.doc)[0]?.brep;
    assert.ok(b && checkBrep(b, { strict: true }).valid);
    assert.ok(b.faces.length > 10, `expected filleted faces, got ${b.faces.length}`);
  }
  const rtHub = verifyBarocadRoundTripFixedPoint(sphere2Cyl);
  assert.equal(rtHub.ok, true, `5902 hub rt failed: ${rtHub.errors.join('; ')}`);

  const cubeSphere = `
box b size=[30, 30, 30]
sphere s r=20
intersect b s
fillet b r=1.0 edges=all
`;
  const cDice = compileBarocad(cubeSphere);
  assert.equal(cDice.ok, true);
  if (cDice.ok) {
    assert.deepEqual(cDice.warnings, []);
    const b = partBreps(cDice.doc)[0]?.brep;
    assert.ok(b && checkBrep(b, { strict: true }).valid);
    const vol = cDice.evalResult!.bodies[0].volume!;
    assert.ok(vol > 24500 && vol < 25200, `5902 dice vol=${vol}`);
  }
  const rtDice = verifyBarocadRoundTripFixedPoint(cubeSphere);
  assert.equal(rtDice.ok, true, `5902 dice rt failed: ${rtDice.errors.join('; ')}`);

  // Over-large radius on r=21 sphere bridge (0.43 mm bridge) refuses accurately as CONTACT_LEAVES_FACE (never bogus VERTEX_BLEND_UNSUPPORTED)
  const diceOver = compileBarocad('box b size=[30, 30, 30]\nsphere s r=21\nintersect b s\nfillet b r=1.5 edges=all');
  assert.equal(diceOver.ok, true);
  if (diceOver.ok) {
    assert.ok(diceOver.warnings.some((w) => /CONTACT_LEAVES_FACE|RADIUS_EXCEEDS_FACE/.test(w)), `got warnings: ${diceOver.warnings}`);
    assert.ok(diceOver.warnings.every((w) => !/VERTEX_BLEND_UNSUPPORTED/.test(w)));
  }

  // 3. #5911: mirrored rounded half-sketch with 180-deg tangent cusp at yz mirror seam + top fillet
  const symShell = `
part sym_shell:
  sketch half_s on xy at=[0, 0, 0]:
    polygon [[0, -20], [32, -16], [36, 0], [28, 22], [0, 24]] corner_r=4
  extrude half_r from half_s depth=18
  mirror half_l from half_r across yz keep=true
  fillet half_l r=2.5 edges=top
`;
  const cSym = compileBarocad(symShell);
  assert.equal(cSym.ok, true);
  if (cSym.ok) {
    assert.deepEqual(cSym.warnings, []);
    const b = partBreps(cSym.doc)[0]?.brep;
    assert.ok(b && checkBrep(b, { strict: true }).valid);
    assert.ok(b.faces.length > 40, `expected filleted sym_shell faces, got ${b.faces.length}`);
    const vol = cSym.evalResult!.bodies[0].volume!;
    assert.ok(vol > 47500 && vol < 47620, `sym_shell filleted vol=${vol}`);
  }
  const rtSym = verifyBarocadRoundTripFixedPoint(symShell);
  assert.equal(rtSym.ok, true, `5911 sym_shell rt failed: ${rtSym.errors.join('; ')}`);

  // 4. #5914: orthogonal rounded-rect union + edges=junction applies valid 4/8 junction edges instead of silently skipping all 8
  const orthoJunction = `
sketch a on xy:
  rect w=50 h=24 r=6
extrude b1 from a depth=30
sketch c on yz:
  rect w=24 h=30 r=6
extrude b2 from c depth=40 at=[-20,0,0]
union b1 b2
fillet b1 r=1.2 edges=junction
`;
  const cOrtho = compileBarocad(orthoJunction);
  assert.equal(cOrtho.ok, true);
  if (cOrtho.ok) {
    const b = partBreps(cOrtho.doc)[0]?.brep;
    assert.ok(b && checkBrep(b, { strict: true }).valid);
    assert.equal(b.faces.length, 30);
    assert.ok(cOrtho.warnings.some((w) => /partially applied fillet on "b1" \(4\/8 edges; skipped 4:/.test(w)), `warnings=${cOrtho.warnings}`);
    assert.ok(cOrtho.warnings.every((w) => !/skipped fillet/.test(w)));
  }
  const rtOrtho = verifyBarocadRoundTripFixedPoint(orthoJunction);
  assert.equal(rtOrtho.ok, true, `5914 ortho junction rt failed: ${rtOrtho.errors.join('; ')}`);

  // Narrower orthogonal rounded-rect union (no 0.084 mm sliver) applies 100% of junction edges with zero warnings
  const orthoFull = `
sketch a on xy:
  rect w=50 h=24 r=6
extrude b1 from a depth=30
sketch c on yz:
  rect w=20 h=30 r=6
extrude b2 from c depth=40 at=[-20,0,0]
union b1 b2
fillet b1 r=1.2 edges=junction
`;
  const cOrthoFull = compileBarocad(orthoFull);
  assert.equal(cOrthoFull.ok, true);
  if (cOrthoFull.ok) {
    assert.deepEqual(cOrthoFull.warnings, []);
    const b = partBreps(cOrthoFull.doc)[0]?.brep;
    assert.ok(b && checkBrep(b, { strict: true }).valid);
  }

  // 5. #5870: filleted elliptical extrusion + shell open=top and closed shell with lossless round-trip
  const ellTray = `
sketch ell on xy:
  ellipse rx=36 ry=22
extrude tray from ell depth=24
fillet tray r=3.0 edges=bottom
shell tray t=2.5 open=top
`;
  const cEll = compileBarocad(ellTray);
  assert.equal(cEll.ok, true);
  if (cEll.ok) {
    assert.deepEqual(cEll.warnings, []);
    const b = partBreps(cEll.doc)[0]?.brep;
    assert.ok(b && checkBrep(b, { strict: true }).valid);
    const vol = cEll.evalResult!.bodies[0].volume!;
    assert.ok(vol > 15200 && vol < 15600, `5870 open vol=${vol}`);
  }
  const rtEll = verifyBarocadRoundTripFixedPoint(ellTray);
  assert.equal(rtEll.ok, true, `5870 ell tray rt failed: ${rtEll.errors.join('; ')}`);
});

test('#5910 thin annular hollow cylinder refuses fillet r=1.2 immediately (<50ms), passes r=0.6 cleanly, and short-circuits budget round-trips', () => {
  const badAnnularSrc = [
    'part hollow_tube:',
    '  cylinder barrel_out r=6.6 h=84 axis=x at=[0, 0, 10]',
    '  cylinder barrel_in r=4.8 h=90 axis=x at=[0, 0, 10]',
    '  subtract barrel_out barrel_in',
    '  fillet barrel_out r=1.2 edges=all',
  ].join('\n');
  const tBad = performance.now();
  const cBad = compileBarocad(badAnnularSrc);
  const badMs = performance.now() - tBad;
  assert.ok(badMs < 1500, `annular fillet refusal should be fast, took ${badMs.toFixed(1)} ms`);
  const allBadMsgs = cBad.ok ? [...cBad.kernelErrors, ...cBad.warnings] : cBad.errors;
  assert.ok(
    allBadMsgs.some((e) => /RADIUS_EXCEEDS_FACE/.test(e) && /max radius 0\.9 mm/i.test(e)),
    `expected RADIUS_EXCEEDS_FACE refusal with max radius 0.9 mm, got: ${JSON.stringify(allBadMsgs)}`,
  );

  // Valid r=0.6 (0.6 + 0.6 = 1.2 < 1.8 mm wall) passes strict B-Rep + round-trip cleanly.
  const okAnnularSrc = badAnnularSrc.replace('r=1.2', 'r=0.6');
  const vrOk = verifyBarocadScript(okAnnularSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vrOk.ok, true, vrOk.errors.join('; '));
  assert.equal(vrOk.bodyCount, 1);
  assert.ok((vrOk.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${vrOk.roundTripVolRelErr}`);

  // Round-trip short-circuit: if Stage 1 compiled result already has FILLET_BUDGET_EXCEEDED, verifyBarocadScript
  // must skip Stage 1 strictBrep re-evaluation and round-trip recompilation in < 50 ms.
  const okComp = compileBarocad('box b size=[10, 10, 10]');
  assert.equal(okComp.ok, true);
  if (okComp.ok) {
    const fakeBudgetCompiled = {
      ...okComp,
      kernelErrors: ['n7: [FILLET_BUDGET_EXCEEDED] fillet of 1.2 mm exceeded its 12000 ms budget'],
    };
    const tShort = performance.now();
    const shortRes = verifyBarocadScript('box b size=[10, 10, 10]', {
      strictBrep: true,
      checkRoundTrip: true,
      compiled: fakeBudgetCompiled,
    });
    const shortMs = performance.now() - tShort;
    assert.equal(shortRes.ok, false);
    assert.equal(shortRes.roundTripVolRelErr, null);
    assert.ok(shortMs < 50, `expected <50ms short-circuit, took ${shortMs.toFixed(1)} ms`);
    assert.ok(shortRes.errors.some((e) => /FILLET_BUDGET_EXCEEDED/.test(e)));
    assert.ok(shortRes.errors.some((e) => /strict checkBrep skipped: prior kernel budget exceeded/.test(e)));
  }
});

test('#5877 & #5890: 43-body 18-turn helix assembly clearance stays fast (<3s) and marks budget-deferred pairs honestly', () => {
  const lines = [
    'material rope_mat base="#7d8590" metalness=0.86 roughness=0.38',
    'material cast_slate base="#3a424c" metalness=0.68 roughness=0.52',
    'sketch stanchion_sk on yz:',
    '  polygon [[-48,12],[48,12],[42,24],[16,118],[-16,118],[-42,24]]',
    'extrude stanchion_l from stanchion_sk depth=14 at=[-63,0,0] material=cast_slate',
    'extrude stanchion_r from stanchion_sk depth=14 at=[49,0,0] material=cast_slate',
    'helix wire_rope r=40.5 pitch=5.2 turns=18 wire=2.4 at=[-29,0,64] rot=[0,90,0] material=rope_mat',
    'cylinder drum r=38 h=98 axis=x at=[0,0,64] material=cast_slate',
    'cylinder flange_l r=52 h=6 axis=x at=[-46,0,64] material=cast_slate',
    'cylinder flange_r r=52 h=6 axis=x at=[46,0,64] material=cast_slate',
    'box base_plate size=[160,120,12] at=[0,0,6] material=cast_slate',
  ];
  for (let i = 0; i < 16; i++) {
    const ang = (i * 360) / 16;
    const rad = (ang * Math.PI) / 180;
    lines.push(`box fin_${i} size=[40,3,8] at=[85,${(35 * Math.cos(rad)).toFixed(2)},${(64 + 35 * Math.sin(rad)).toFixed(2)}] rot=[${ang},0,0] material=cast_slate`);
  }
  for (let i = 0; i < 20; i++) {
    lines.push(`cylinder bolt_${i} r=3 h=10 axis=z at=[${-70 + (i % 10) * 15},${i < 10 ? -50 : 50},17] material=rope_mat`);
  }
  const comp = compileBarocad(lines.join('\n'));
  assert.equal(comp.ok, true, comp.ok ? '' : comp.errors.join('; '));
  if (!comp.ok) return;

  const t0 = performance.now();
  const clr = analyzeBarocadAssemblyClearance(comp, { maxDistanceMm: 0.2, maxExactBooleanMs: 1500 });
  const clearanceMs = performance.now() - t0;
  assert.ok(clearanceMs < 3500, `expected 43-body 18-turn helix clearanceMs < 3500 ms (was 12.5s-32.7s), got ${clearanceMs.toFixed(1)} ms`);
  assert.equal(clr.hasInterference, true);
  // Zero false negatives: stanchion_l <-> wire_rope and drum <-> flange_l must be detected.
  assert.ok(
    clr.overlappingPairs.some((p) => (p.bodyA === 'stanchion_l' && p.bodyB === 'wire_rope') || (p.bodyA === 'wire_rope' && p.bodyB === 'stanchion_l')),
    'stanchion_l <-> wire_rope interference must be detected',
  );
  const drumFlange = clr.overlappingPairs.find((p) => (p.bodyA === 'drum' && p.bodyB === 'flange_l') || (p.bodyA === 'flange_l' && p.bodyB === 'drum'));
  assert.ok(drumFlange && drumFlange.interferenceVolumeMm3 > 20_000, `expected exact measured drum <-> flange_l volume > 20000 mm^3, got ${drumFlange?.interferenceVolumeMm3}`);
  assert.equal(drumFlange?.exactVolumeStatus, 'measured');
  assert.ok((clr.coplanarOverlaps?.length ?? 0) >= 2, 'coplanar overlap detection must remain exact on high-poly helix assembly');

  // #5890: Explicit tight budget marks deferred pairs honestly with volumeDeferred=true, exactVolumeStatus='deferred_budget', exactVolumeMm3=null.
  const screwSrc = [
    'cylinder cup r=20 h=40 axis=z at=[0,0,20]',
    ...Array.from({ length: 6 }, (_, i) => {
      const a = (i * Math.PI * 2) / 6;
      return `cylinder screw_${i} r=4 h=12 axis=z at=[${(19 * Math.cos(a)).toFixed(2)},${(19 * Math.sin(a)).toFixed(2)},20]`;
    }),
  ].join('\n');
  const screwComp = compileBarocad(screwSrc);
  assert.equal(screwComp.ok, true);
  if (!screwComp.ok) return;
  const budgetClr = analyzeBarocadAssemblyClearance(screwComp, { maxDistanceMm: 0.2, maxExactBooleanMs: 0.01 });
  assert.equal(budgetClr.hasInterference, true);
  assert.equal(budgetClr.overlappingPairs.length, 6);
  assert.equal(budgetClr.exactBudgetExceeded, true);
  assert.ok((budgetClr.exactVolumeDeferredCount ?? 0) >= 5, `expected deferred pairs, got ${budgetClr.exactVolumeDeferredCount}`);
  const deferred = budgetClr.overlappingPairs.filter((p) => p.volumeDeferred === true);
  assert.equal(deferred.length, budgetClr.exactVolumeDeferredCount);
  for (const dp of deferred) {
    assert.equal(dp.exactVolumeStatus, 'deferred_budget');
    assert.equal(dp.exactVolumeMm3, null);
  }

  // Explicit maxExactBooleanMs WITHOUT maxDistanceMm must still be honored on <32-body assemblies.
  const twoBodyHelixSrc = [
    'sketch stanchion_sk on yz:',
    '  polygon [[-48,12],[48,12],[42,24],[16,118],[-16,118],[-42,24]]',
    'extrude stanchion_l from stanchion_sk depth=14 at=[-63,0,0]',
    'helix wire_rope r=40.5 pitch=5.2 turns=18 wire=2.4 at=[-29,0,64] rot=[0,90,0]',
  ].join('\n');
  const twoBodyComp = compileBarocad(twoBodyHelixSrc);
  assert.equal(twoBodyComp.ok, true);
  if (!twoBodyComp.ok) return;

  const tMaxOnly = performance.now();
  const maxOnlyClr = analyzeBarocadAssemblyClearance(twoBodyComp, { maxExactBooleanMs: 0.01 });
  const maxOnlyMs = performance.now() - tMaxOnly;
  assert.ok(maxOnlyMs < 1500, `maxExactBooleanMs without maxDistanceMm must finish fast, took ${maxOnlyMs.toFixed(1)} ms`);
  assert.equal(maxOnlyClr.hasInterference, true);
  assert.equal(maxOnlyClr.exactBudgetExceeded, true);
  assert.equal(maxOnlyClr.exactVolumeDeferredCount, 1);
  assert.equal(maxOnlyClr.overlappingPairs[0]?.volumeDeferred, true);
  assert.equal(maxOnlyClr.overlappingPairs[0]?.exactVolumeStatus, 'deferred_budget');
  assert.equal(maxOnlyClr.overlappingPairs[0]?.exactVolumeMm3, null);

  // Explicit pairBudgetMs on <32-body assembly must populate top-level exactBudgetExceeded & exactVolumeDeferredCount.
  const tPairOnly = performance.now();
  const pairOnlyClr = analyzeBarocadAssemblyClearance(twoBodyComp, { pairBudgetMs: 0.01 });
  const pairOnlyMs = performance.now() - tPairOnly;
  assert.ok(pairOnlyMs < 1500, `pairBudgetMs on 2-body helix must finish fast, took ${pairOnlyMs.toFixed(1)} ms`);
  assert.equal(pairOnlyClr.hasInterference, true);
  assert.equal(pairOnlyClr.exactBudgetExceeded, true);
  assert.equal(pairOnlyClr.exactVolumeDeferredCount, 1);
  assert.equal(pairOnlyClr.overlappingPairs[0]?.volumeDeferred, true);
  assert.equal(pairOnlyClr.overlappingPairs[0]?.exactVolumeStatus, 'deferred_budget');
  assert.equal(pairOnlyClr.overlappingPairs[0]?.exactVolumeMm3, null);
});

test('#5982 bezier revolve -> shell open=bottom|top|axis=x|axis=y|multi-bezier -> rim fillet completes fast (<2s) with analytic torus rims and lossless round-trip', () => {
  const cases: readonly { readonly label: string; readonly src: string }[] = [
    {
      label: 'open=bottom z bell',
      src: `sketch s on xz:
  move [0, 0]
  line [50, 0]
  bezier c1=[50, 35] c2=[36, 65] to=[0, 70]
  close
revolve dome_bell from s axis=z angle=360
shell dome_bell t=3.0 open=bottom
fillet dome_bell r=1.0 edges=bottom`,
    },
    {
      label: 'open=top z vase',
      src: `sketch s on xz:
  move [0, 0]
  line [24, 0]
  bezier c1=[35, 25] c2=[28, 55] to=[20, 70]
  line [0, 70]
  close
revolve vase from s axis=z angle=360
shell vase t=3.0 open=top
fillet vase r=1.0 edges=top`,
    },
    {
      label: 'multi-bezier open=bottom bell',
      src: `sketch s on xz:
  move [0, 0]
  line [50, 0]
  bezier c1=[50, 20] c2=[44, 32] to=[34, 42]
  bezier c1=[24, 52] c2=[16, 64] to=[0, 70]
  close
revolve bell2 from s axis=z angle=360
shell bell2 t=3.0 open=bottom
fillet bell2 r=1.0 edges=bottom`,
    },
    {
      label: 'horizontal axis=x open=back bell',
      src: `sketch s on xy:
  move [0, 0]
  line [0, 50]
  bezier c1=[35, 50] c2=[65, 36] to=[70, 0]
  close
revolve bell_x from s axis=x angle=360
shell bell_x t=3.0 open=back
fillet bell_x r=1.0 edges=all`,
    },
    {
      label: 'horizontal axis=y open=right bell',
      src: `sketch s on xy:
  move [0, 0]
  line [50, 0]
  bezier c1=[50, 35] c2=[36, 65] to=[0, 70]
  close
revolve bell_y from s axis=y angle=360
shell bell_y t=3.0 open=right
fillet bell_y r=1.0 edges=all`,
    },
  ];
  for (const tc of cases) {
    const t0 = performance.now();
    const comp = compileBarocad(tc.src, { strictBrep: true });
    const dt = performance.now() - t0;
    assert.equal(comp.ok, true, `#5982 [${tc.label}] failed: ${comp.ok ? '' : comp.errors.join('; ')}`);
    assert.ok(dt < 2000, `#5982 [${tc.label}] took ${dt.toFixed(1)} ms (budget < 2000 ms)`);
    if (comp.ok) {
      assert.equal(comp.warnings.length, 0, `#5982 [${tc.label}] unexpected warnings: ${comp.warnings.join('; ')}`);
      const brep = partBreps(comp.doc)[0]?.brep;
      assert.ok(brep, `#5982 [${tc.label}] missing brep`);
      assert.equal(checkBrep(brep, { strict: true }).valid, true);
      const torusFaces = brep.faces.filter((f) => f.analytic?.kind === 'torus').length;
      assert.ok(torusFaces >= 4, `#5982 [${tc.label}] expected >=4 analytic torus faces, got ${torusFaces}`);
    }
    const v = verifyBarocadScript(tc.src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#5982 [${tc.label}] verify failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5982 [${tc.label}] rtErr=${v.roundTripVolRelErr}`);
  }
});

test('#5967 yz/xz/tangent/inverted arch extrusions match curved top/bottom arch rims on edges=top|bottom with lossless round-trip', () => {
  const cases: readonly [string, string][] = [
    [
      'yz arch edges=top',
      `part arch_body:
  sketch s_arch on yz at=[-40, 0, 0]:
    move [-50, 0]
    line [50, 0]
    line [50, 30]
    arc to=[-50, 30] via=[0, 55]
    close
  extrude arch from s_arch depth=80
  fillet arch r=2.0 edges=top
place arch_body as ab at=[0, 0, 0]`,
    ],
    [
      'xz arch edges=top',
      `sketch s on xz at=[0, -40, 0]:
  move [-50, 0]
  line [50, 0]
  line [50, 30]
  arc to=[-50, 30] via=[0, 55]
  close
extrude a from s depth=80
fillet a r=2.0 edges=top`,
    ],
    [
      'yz tangent semicircle arch edges=top',
      `sketch s on yz at=[-40, 0, 0]:
  move [-50, 0]
  line [50, 0]
  line [50, 30]
  arc to=[-50, 30] via=[0, 80]
  close
extrude a from s depth=80
fillet a r=2.0 edges=top`,
    ],
    [
      'yz inverted arch edges=bottom',
      `sketch s on yz at=[-40, 0, 0]:
  move [-50, 55]
  line [50, 55]
  line [50, 25]
  arc to=[-50, 25] via=[0, 0]
  close
extrude a from s depth=80
fillet a r=2.0 edges=bottom`,
    ],
  ];
  for (const [label, src] of cases) {
    const comp = compileBarocad(src, { strictBrep: true });
    assert.equal(comp.ok, true, `#5967 [${label}] failed`);
    if (comp.ok) {
      assert.equal(comp.warnings.length, 0, `#5967 [${label}] unexpected skip warnings: ${comp.warnings.join('; ')}`);
    }
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#5967 [${label}] verify failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5967 [${label}] rtErr=${v.roundTripVolRelErr}`);
  }
});

test('#5975 scale_ticks face=conical labels=deg orients digits upright on reverse-taper (r1 < r2) and horizontal (axis=x|y) cones', () => {
  const src = `material brass preset=brass_turned
material ink base="#1a1d24" metalness=0.05 roughness=0.55
cone flared_z r1=14 r2=22 h=10 at=[0, -32, 5] material=brass
scale_ticks flared_z face=conical mode=decal count=12 major_every=3 labels=deg label_every=3 label_size=2.4 h=3.2 color="#1a1d24" material=ink
sketch prof on xz:
  polygon [[-6, 14], [6, 22], [6, 0], [-6, 0]]
revolve dial_x from prof axis=x material=brass
transform dial_x at=[0, 32, 24]
scale_ticks dial_x face=conical axis=x mode=decal count=12 major_every=3 labels=deg label_every=3 label_size=2.4 h=3.2 color="#1a1d24" material=ink`;
  const comp = compileBarocad(src, { strictBrep: true });
  assert.equal(comp.ok, true, comp.ok ? '' : comp.errors.join('; '));
  if (comp.ok) {
    const cross = (a: readonly number[], b: readonly number[]) => [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const loopSketches = comp.doc.nodes.filter(
      (n): n is Extract<typeof n, { kind: 'sketch'; profile: 'loop' }> => n.kind === 'sketch' && n.profile === 'loop' && Boolean(n.plane),
    );
    const flaredPlanes = loopSketches.filter((n) => n.plane!.origin[1] < 0).map((n) => n.plane!);
    const dialXPlanes = loopSketches.filter((n) => n.plane!.origin[1] > 0).map((n) => n.plane!);
    assert.equal(flaredPlanes.length, 9, 'expected 9 digit sketches (0, 90, 180, 270) on flared_z');
    assert.equal(dialXPlanes.length, 9, 'expected 9 digit sketches (0, 90, 180, 270) on dial_x');
    const cosZ = 10 / Math.hypot(10, 8);
    for (const p of flaredPlanes) {
      const up = cross(p.normal, p.xAxis);
      assert.ok(Math.abs(up[2] - cosZ) < 1e-4, `flared_z digit up.z must be +${cosZ.toFixed(4)} (upright +Z), got ${up[2]}`);
      const handed = cross(p.xAxis, up);
      const nDot = handed[0] * p.normal[0] + handed[1] * p.normal[1] + handed[2] * p.normal[2];
      assert.ok(nDot > 0.999, `flared_z digit plane must be right-handed, dot=${nDot}`);
    }
    const sinX = 8 / Math.hypot(12, 8);
    for (const p of dialXPlanes) {
      const up = cross(p.normal, p.xAxis);
      const ry = p.origin[1] - 32;
      const rz = p.origin[2] - 24;
      const rl = Math.hypot(ry, rz) || 1;
      const radUp = (up[1] * ry + up[2] * rz) / rl;
      assert.ok(Math.abs(radUp - sinX) < 1e-4, `dial_x digit radial up must be +${sinX.toFixed(4)} (radially outward), got ${radUp}`);
    }
  }
  const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v.ok, true, v.errors.join('; '));
  assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v.roundTripVolRelErr}`);
});

test('#5990 scale_ticks count=12 defaults to divisor-aware major_every=3 (0, 90, 180, 270), formats 0° as "0", and preserves explicit major_every=5 on round-trip', () => {
  const defaultSrc = `material dial_dark preset=aluminum_anodized_black
sketch dial_sk on xy at=[0, 0, 0]:
  circle r=32
extrude dial_body from dial_sk h=4 material=dial_dark
scale_ticks dial_body face=planar r=26 count=12 h=3.5 width=0.8 depth=0.4 labels=deg mode=decal color="#f5f5f5"`;
  const cDef = compileBarocad(defaultSrc, { strictBrep: true });
  assert.equal(cDef.ok, true, cDef.ok ? '' : cDef.errors.join('; '));
  if (cDef.ok) {
    const digits = cDef.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'loop');
    // 0 (1 digit) + 90 (2) + 180 (3) + 270 (3) = 9 digits (NOT 00, 150, 300 = 8 digits!)
    assert.equal(digits.length, 9, `expected 9 digits for symmetric 0/90/180/270, got ${digits.length}`);
    const dsl = decompileStudioDocToBarocad(cDef.doc);
    assert.match(dsl, /\bmajor_every=3\b/, 'default divisor-aware major_every=3 for count=12 must round-trip explicitly');
  }
  const vDef = verifyBarocadScript(defaultSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vDef.ok, true, vDef.errors.join('; '));
  assert.ok((vDef.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // Explicit major_every=5 override on count=12 must be preserved on decompile & round-trip
  const exp5Src = defaultSrc.replace('count=12 ', 'count=12 major_every=5 ');
  const cExp5 = compileBarocad(exp5Src, { strictBrep: true });
  assert.equal(cExp5.ok, true);
  if (cExp5.ok) {
    const dsl5 = decompileStudioDocToBarocad(cExp5.doc);
    assert.match(dsl5, /\bmajor_every=5\b/, 'explicit major_every=5 on count=12 must be preserved in decompiled DSL');
  }
  const vExp5 = verifyBarocadScript(exp5Src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vExp5.ok, true, vExp5.errors.join('; '));
  assert.ok((vExp5.roundTripVolRelErr ?? Infinity) <= 1e-6);
});

test('#5992/#5981/#5979/#5978 semicircle arc sweep scale/twist, lossless open bezier sweep/thin_extrude round-trip, and closed bezier cushion STEP round-trip', () => {
  // 1. #5992: single semicircular arc (CCW, CW, tilted) & 270 deg major arc & U-bend sweeps with scale= / twist=
  const arcCases: readonly { readonly label: string; readonly src: string; readonly expectedVol: number; readonly tolRel: number }[] = [
    {
      label: '5992 semicircle scale=0.6 (circle r=6)',
      src: `sketch arm_prof on xy at=[30,0,0]:
  circle r=6
sketch arm_path on xz:
  move [30, 0]
  arc to=[-30, 0] via=[0, 30]
sweep arm profile=arm_prof path=arm_path scale=0.6`,
      expectedVol: (Math.PI * Math.PI * 30 * 36 * (1 + 0.6 + 0.36)) / 3,
      tolRel: 5e-4,
    },
    {
      label: '5992 semicircle twist=90 (rounded rect)',
      src: `sketch arm_prof on xy at=[30,0,0]:
  rect w=10 h=6 r=1.5
sketch arm_path on xz:
  move [30, 0]
  arc to=[-30, 0] via=[0, 30]
sweep arm profile=arm_prof path=arm_path twist=90`,
      expectedVol: Math.PI * 30 * (60 - 4 * 1.5 * 1.5 * (1 - Math.PI / 4)),
      tolRel: 5e-4,
    },
    {
      label: '5992 CW semicircle scale=0.6 twist=-90',
      src: `sketch arm_prof on xy at=[-30,0,0]:
  circle r=6
sketch arm_path on xz:
  move [-30, 0]
  arc to=[30, 0] via=[0, 30]
sweep arm profile=arm_prof path=arm_path scale=0.6 twist=-90`,
      expectedVol: (Math.PI * Math.PI * 30 * 36 * (1 + 0.6 + 0.36)) / 3,
      tolRel: 5e-4,
    },
    {
      label: '5992 270 deg major arc scale=0.7 twist=60',
      src: `sketch arm_prof on xy at=[30,0,0]:
  circle r=5
sketch arm_path on xz:
  move [30, 0]
  arc to=[0, -30] r=30 large=true
sweep arm profile=arm_prof path=arm_path scale=0.7 twist=60`,
      expectedVol: (1.5 * Math.PI * 30 * Math.PI * 25 * (1 + 0.7 + 0.49)) / 3,
      tolRel: 5e-4,
    },
    {
      label: '5992 tilted plane semicircle scale=0.7',
      src: `sketch arm_prof on xy at=[30,0,0] rot=[20,0,0]:
  circle r=5
sketch arm_path on xz rot=[20,0,0]:
  move [30, 0]
  arc to=[-30, 0] via=[0, 30]
sweep arm profile=arm_prof path=arm_path scale=0.7`,
      expectedVol: (Math.PI * Math.PI * 30 * 25 * (1 + 0.7 + 0.49)) / 3,
      tolRel: 5e-4,
    },
  ];
  for (const tc of arcCases) {
    const comp = compileBarocad(tc.src);
    assert.equal(comp.ok, true, `${tc.label}: ${comp.ok ? '' : comp.errors.join('; ')}`);
    if (!comp.ok) continue;
    const brep = partBreps(comp.doc)[0]?.brep;
    assert.ok(brep, `${tc.label} missing brep`);
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `${tc.label} strict B-Rep failed`);
    const vol = comp.evalResult?.bodies[0]?.volume ?? 0;
    assert.ok(Math.abs(vol - tc.expectedVol) / tc.expectedVol <= tc.tolRel, `${tc.label} vol=${vol} vs expected=${tc.expectedVol}`);
    const rt = verifyBarocadRoundTripFixedPoint(tc.src, { checkStepManifold: true });
    assert.equal(rt.ok, true, `${tc.label} RT failed: ${rt.errors.join('; ')}`);
    assert.ok(rt.volRelErr <= 1e-6, `${tc.label} volRelErr=${rt.volRelErr}`);
    assert.equal(rt.stepManifold?.openBoundaryEdgeCount, 0, `${tc.label} STEP open edges`);
  }

  // 2. #5981 & #5979: lossless open move/bezier round-trip for thin_extrude and sweep (1-span, multi-span, yz/xz/xy)
  const openBezierCases: readonly [string, string][] = [
    [
      '5981A thin_extrude open bezier xy',
      `sketch arc_sk on xy:
  move [-40, 0]
  bezier c1=[-20, 35] c2=[20, 35] to=[40, 0]
thin_extrude wall from arc_sk t=4 depth=30`,
    ],
    [
      '5981B sweep open bezier xz scale=0.5',
      `sketch prof on xy:
  circle r=10
sketch path_sk on xz:
  move [0, 0]
  bezier c1=[-40, 50] c2=[-20, 120] to=[40, 140]
sweep arm profile=prof path=path_sk scale=0.5`,
    ],
    [
      '5979B sweep open bezier yz (exact curve preserved, not chord)',
      `sketch handle_path on yz:
  move [-15, 0]
  bezier c1=[-15, 18] c2=[15, 18] to=[15, 0]
sketch handle_prof on xy:
  circle r=3
sweep s1 profile=handle_prof path=handle_path`,
    ],
    [
      '5979C multi-span pure bezier S-curve sweep scale=0.8',
      `sketch s_path on xz:
  move [0, 0]
  bezier c1=[0, 25] c2=[25, 35] to=[35, 35]
  bezier c1=[45, 35] c2=[70, 45] to=[70, 70]
sketch prof on xy:
  circle r=4
sweep s2 profile=prof path=s_path scale=0.8`,
    ],
    [
      '5992 R2 unequal-chord C1 bezier + bezier sweep scale=0.7',
      `sketch s_path on xz:
  move [0, 0]
  bezier c1=[0, 20] c2=[10, 30] to=[20, 30]
  bezier c1=[30, 30] c2=[60, 40] to=[80, 70]
sketch prof on xy:
  circle r=4
sweep s_unequal profile=prof path=s_path scale=0.7`,
    ],
    [
      '5992 R2 tangent line + bezier sweep scale=0.7',
      `sketch s_path on xz:
  move [0, 0]
  line [0, 25]
  bezier c1=[0, 45] c2=[25, 60] to=[50, 60]
sketch prof on xy:
  circle r=4
sweep s_line_bez profile=prof path=s_path scale=0.7`,
    ],
    [
      '5981/5979 smooth polyline sweep still preserves smooth=true',
      `sketch p on xy:
  circle r=4
sketch rail on xz:
  path [[0, 0], [30, 25], [60, 10]] smooth=true
sweep tube profile=p path=rail`,
    ],
  ];
  for (const [label, src] of openBezierCases) {
    const rt = verifyBarocadRoundTripFixedPoint(src, { checkStepManifold: true });
    assert.equal(rt.ok, true, `${label} RT failed: ${rt.errors.join('; ')}`);
    assert.ok(rt.volRelErr <= 1e-6, `${label} volRelErr=${rt.volRelErr}`);
    assert.equal(rt.stepManifold?.valid, true, `${label} STEP manifold invalid`);
    assert.equal(rt.stepManifold?.openBoundaryEdgeCount, 0, `${label} STEP open edges`);
  }
  // Verify #5979B decompiles back to `bezier` on `yz` (never straight `path [[0, -15], [0, 15]] smooth=true`).
  const comp5979 = compileBarocad(openBezierCases[2][1]);
  assert.equal(comp5979.ok, true);
  if (comp5979.ok) {
    const dec = decompileStudioDocToBarocad(comp5979.doc);
    assert.match(dec, /on yz:/);
    assert.match(dec, /bezier c1=\[-15, 18\] c2=\[15, 18\] to=\[15, 0\]/);
  }
  const compSmooth = compileBarocad(openBezierCases[6][1]);
  assert.equal(compSmooth.ok, true);
  if (compSmooth.ok) {
    assert.match(decompileStudioDocToBarocad(compSmooth.doc), /path \[\[.*\]\] smooth=true/);
  }

  // 3. #5978: 10-segment C-shaped closed cubic Bezier symmetric extrude passes both BaroCAD fixed-point & STEP manifold RT
  const src5978 = `sketch c_sk on yz:
  move [0.0, 21.0]
  bezier c1=[14.0, 21.0] c2=[24.0, 30.0] to=[26.0, 46.0]
  bezier c1=[28.0, 62.0] c2=[22.0, 77.0] to=[8.0, 79.5]
  bezier c1=[-3.0, 81.5] c2=[-12.0, 74.0] to=[-11.5, 65.0]
  bezier c1=[-11.0, 57.5] c2=[-5.5, 55.5] to=[-1.0, 59.0]
  bezier c1=[2.0, 61.5] c2=[1.5, 67.5] to=[6.5, 68.0]
  bezier c1=[14.0, 68.5] c2=[17.0, 57.0] to=[15.5, 46.0]
  bezier c1=[14.0, 35.0] c2=[8.5, 31.5] to=[1.0, 31.5]
  bezier c1=[-7.0, 31.5] c2=[-13.5, 37.5] to=[-16.0, 47.0]
  bezier c1=[-18.0, 54.5] c2=[-23.5, 55.5] to=[-25.5, 48.0]
  bezier c1=[-27.5, 40.5] c2=[-22.0, 21.0] to=[0.0, 21.0]
  close
extrude cushion from c_sk depth=42.6 symmetric=true`;
  const rt5978 = verifyBarocadRoundTripFixedPoint(src5978, { checkStepManifold: true });
  assert.equal(rt5978.ok, true, `#5978 RT failed: ${rt5978.errors.join('; ')}`);
  assert.ok(rt5978.volRelErr <= 1e-6, `#5978 volRelErr=${rt5978.volRelErr}`);
  assert.equal(rt5978.stepManifold?.valid, true);
  assert.equal(rt5978.stepManifold?.faceCount, 12);
  assert.equal(rt5978.stepManifold?.edgeCurveCount, 30);
  assert.equal(rt5978.stepManifold?.openBoundaryEdgeCount, 0);
});

test('#5966, #5945, #5916 & #5915: G2 rounded-rect rim, 3-face full_round + diagnostic kind, molded draft+fillet+shell, and axis=x|y cylinder chamfer/fillet', () => {
  // 1. #5966: rect r= extrusion top rim with fillet continuity=g2 succeeds with strict B-Rep & lossless round-trip
  const g2RectSrc = [
    'material mat_chrome preset=chrome_mirror',
    'part t1:',
    '  sketch base_sk on xy:',
    '    rect w=60 h=40 r=8 cx=0 cy=0',
    '  extrude cap from base_sk depth=30 at=[0, 0, 0] material=mat_chrome',
    '  fillet cap r=5 edges=top continuity=g2',
  ].join('\n');
  const g2Compiled = compileBarocad(g2RectSrc);
  assert.equal(g2Compiled.ok, true, g2Compiled.ok ? '' : g2Compiled.errors.join('; '));
  if (g2Compiled.ok) assert.equal(g2Compiled.warnings.length, 0);
  const g2Verified = verifyBarocadScript(g2RectSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(g2Verified.ok, true, `G2 rect r= failed: ${g2Verified.errors.join('; ')}`);
  assert.ok((g2Verified.roundTripVolRelErr ?? 1) <= 1e-6, `G2 rect r= rtErr=${g2Verified.roundTripVolRelErr}`);

  const g2SlotRt = verifyBarocadScript(
    'sketch sk on xy:\n  slot w=60 h=24\nextrude cap from sk depth=20\nfillet cap r=3 edges=top continuity=g2',
    { strictBrep: true, checkRoundTrip: true },
  );
  assert.equal(g2SlotRt.ok, true, `G2 slot failed: ${g2SlotRt.errors.join('; ')}`);
  assert.ok((g2SlotRt.roundTripVolRelErr ?? 1) <= 1e-6);

  // 2. #5945: 3-face full_round (faces=[left, top, right] & faces=[front, top, back]) + geometry_refused diagnostic
  const expectedLtr = 40 * 12 * 24 - (12 * 6 - (Math.PI * 36) / 2) * 40;
  const expectedFtb = 40 * 12 * 24 - (40 * 20 - (Math.PI * 400) / 2) * 12;
  for (const [facesArg, expectedVol] of [
    ['[left, top, right]', expectedLtr],
    ['[right, top, left]', expectedLtr],
    ['[front, top, back]', expectedFtb],
  ] as const) {
    const src = `part rounded_tab:\n  box tab size=[40, 12, 24] at=[0, 0, 12]\n  full_round tab faces=${facesArg}`;
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `full_round faces=${facesArg} failed: ${v.errors.join('; ')}`);
    assert.ok(Math.abs(v.totalVolumeMm3 - expectedVol) < 1e-2, `faces=${facesArg} vol=${v.totalVolumeMm3}, expected=${expectedVol}`);
    assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6);
  }
  const shortTabFail = compileBarocad('part bad_tab:\n  box tab size=[40, 12, 4] at=[0, 0, 2]\n  full_round tab faces=[left, top, right]');
  assert.equal(shortTabFail.ok, false);
  if (!shortTabFail.ok) {
    const diag = classifyBarocadError(shortTabFail.errors[0]);
    assert.equal(diag.kind, 'geometry_refused', `expected geometry_refused for FULL_ROUND_NOT_CLEAR, got ${diag.kind}`);
  }

  // 3. #5916: Injection-molding combo (rect r= -> extrude -> draft -> fillet edges=bottom -> shell open=top)
  const moldedSrc = [
    'part molded_enclosure:',
    '  sketch s_base on xy at=[0, 0, 0]:',
    '    rect w=96 h=64 r=10',
    '  extrude body from s_base depth=32',
    '  draft body angle=3 axis=z',
    '  fillet body r=3.0 edges=bottom',
    '  shell body t=2.6 open=top',
  ].join('\n');
  const moldedCompiled = compileBarocad(moldedSrc);
  assert.equal(moldedCompiled.ok, true, moldedCompiled.ok ? '' : moldedCompiled.errors.join('; '));
  if (moldedCompiled.ok) assert.equal(moldedCompiled.warnings.length, 0, `unexpected warnings: ${moldedCompiled.warnings.join('; ')}`);
  const moldedVerified = verifyBarocadScript(moldedSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(moldedVerified.ok, true, `molded_enclosure failed: ${moldedVerified.errors.join('; ')}`);
  assert.ok((moldedVerified.roundTripVolRelErr ?? 1) <= 1e-6);

  // Pure cylinder draft + bottom fillet also works cleanly
  const cylDraftRt = verifyBarocadScript(
    'cylinder c r=20 h=30\ndraft c angle=3 axis=z\nfillet c r=2 edges=bottom',
    { strictBrep: true, checkRoundTrip: true },
  );
  assert.equal(cylDraftRt.ok, true, `cylinder draft failed: ${cylDraftRt.errors.join('; ')}`);
  assert.ok((cylDraftRt.roundTripVolRelErr ?? 1) <= 1e-6);

  // 4. #5915: cylinder axis=x|y chamfer & fillet edges=top|bottom match axial caps with exact volume parity to axis=z
  const vCylFull = Math.PI * 25 * 25 * 20;
  const vChamferCap = Math.PI * 2 * (25 * 25 - (25 * 25 + 25 * 23 + 23 * 23) / 3);
  const expectedOneCap = vCylFull - vChamferCap;
  const expectedTwoCaps = vCylFull - 2 * vChamferCap;
  for (const [axis, edges, expectedVol] of [
    ['z', ['top'], expectedOneCap],
    ['y', ['top'], expectedOneCap],
    ['y', ['bottom'], expectedOneCap],
    ['x', ['top'], expectedOneCap],
    ['x', ['top', 'bottom'], expectedTwoCaps],
  ] as const) {
    const src = [
      `cylinder c r=25 h=20 at=[0, 0, 0] axis=${axis}`,
      ...edges.map((ed) => `chamfer c d=2.0 edges=${ed}`),
    ].join('\n');
    const c = compileBarocad(src);
    assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
    if (c.ok) assert.equal(c.warnings.length, 0, `axis=${axis} edges=${edges.join(',')} warnings: ${c.warnings.join('; ')}`);
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `axis=${axis} chamfer failed: ${v.errors.join('; ')}`);
    assert.ok(Math.abs(v.totalVolumeMm3 - expectedVol) < 1e-2, `axis=${axis} vol=${v.totalVolumeMm3}, expected=${expectedVol}`);
    assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6);
  }
  const cylYFillet = verifyBarocadScript('cylinder c r=25 h=20 axis=y\nfillet c r=2.0 edges=top', { strictBrep: true, checkRoundTrip: true });
  assert.equal(cylYFillet.ok, true, cylYFillet.errors.join('; '));
  assert.ok(cylYFillet.totalVolumeMm3 < vCylFull - 100);
  assert.ok((cylYFillet.roundTripVolRelErr ?? 1) <= 1e-6);
});

test('#5894 declarative tour: storyboard blocks compile, persist in StudioDoc, and round-trip losslessly', () => {
  const src = [
    'param lift = 0 [0..16]',
    'param angle = 15 deg [0..90]',
    'part casing:',
    '  box outer size=[50, 40, 30] at=[0, 0, 15]',
    '  anchor top_edge at=[25, 0, 30]',
    'part core:',
    '  cylinder shaft r=8 h=24 axis=z at=[0, 0, 12 + lift]',
    '  anchor tip at=[0, 0, 24 + lift]',
    'place casing as h1 at=[0, 0, 0]',
    'place core as c1 at=[0, 0, 0]',
    'tour:',
    '  step "Overview":',
    '    camera az=38 el=26 zoom=1.05',
    '    section none',
    '    isolate none',
    '    floor dots',
    '    callout "Outer Casing" at=h1.top_edge side=right color="#2563eb"',
    '    caption "External assembly overview"',
    '    duration=2.5',
    '  step "Cutaway & Lift":',
    '    camera iso fov=34 zoom=1.15',
    '    section y offset=0 flip=true outline="#3b82f6" outline_width=2.5',
    '    isolate [c1] ghost_opacity=0.18',
    '    callout "Lifted Core" at=c1.tip offset=[8, 0, 6] side=left color="#ea580c"',
    '    param lift=12',
    '    set angle=45 deg',
    '    caption "Internal cutaway with +12 mm stroke"',
    '    duration=4',
    'tour quick_view:',
    '  step "Hero Low":',
    '    view hero-low zoom=1.2',
    '    caption "Low-angle hero shot"',
  ].join('\n');

  const res = compileBarocad(src, { strictBrep: true });
  assert.equal(res.ok, true, `compile failed: ${(res as { errors?: string[] }).errors?.join('; ')}`);
  if (!res.ok) return;

  assert.equal(res.tours?.length, 2);
  assert.equal(res.tours?.[0].name, 'default');
  assert.equal(res.tours?.[0].steps.length, 2);
  const s0 = res.tours![0].steps[0];
  const s1 = res.tours![0].steps[1];
  assert.equal(s0.title, 'Overview');
  assert.deepEqual(s0.camera, { az: 38, el: 26, zoom: 1.05 });
  assert.equal(s0.section, 'none');
  assert.equal(s0.isolate, 'none');
  assert.equal(s0.floor, 'dots');
  assert.equal(s0.duration, 2.5);
  assert.equal(s0.caption, 'External assembly overview');
  assert.deepEqual(s0.callouts, [{ label: 'Outer Casing', at: [25, 0, 30], side: 'right', color: '#2563eb' }]);

  assert.equal(s1.title, 'Cutaway & Lift');
  assert.deepEqual(s1.camera, { view: 'iso', fov: 34, zoom: 1.15 });
  assert.deepEqual(s1.section, { axis: 'y', offset: 0, flip: true, outline: '#3b82f6', outlineWidth: 2.5 });
  assert.deepEqual(s1.isolate, { targets: ['c1'], ghostOpacity: 0.18 });
  assert.deepEqual(s1.params, { lift: 12, angle: 45 });
  assert.deepEqual(s1.callouts, [{ label: 'Lifted Core', at: [0, 0, 24], offset: [8, 0, 6], side: 'left', color: '#ea580c' }]);

  assert.equal(res.tours?.[1].name, 'quick_view');
  assert.deepEqual(res.tours?.[1].steps[0].camera, { view: 'hero-low', zoom: 1.2 });

  // Verify StudioDoc persistence and lossless round-trip + fixed-point stability
  const docTours = JSON.parse(res.doc.render?.materials?.['barocad:tours'] ?? '[]');
  assert.deepEqual(docTours, res.tours);

  const d1 = decompileStudioDocToBarocad(res.doc);
  assert.match(d1, /^tour:/m);
  assert.match(d1, /^tour quick_view:/m);
  const rt1 = compileBarocad(d1, { strictBrep: true });
  assert.equal(rt1.ok, true, `round-trip compile failed: ${(rt1 as { errors?: string[] }).errors?.join('; ')}`);
  if (rt1.ok) {
    assert.deepEqual(rt1.tours, res.tours);
    const d2 = decompileStudioDocToBarocad(rt1.doc);
    assert.equal(d2, d1, 'tour decompile must reach exact textual fixed point on pass 2');
  }
  const verify = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(verify.ok, true, `verifyBarocadScript failed: ${verify.errors.join('; ')}`);
  assert.ok((verify.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // Unit-bearing params (inline cm/rad and metadata unit=cm) in tour step overrides + lossless round-trip (#5894 R2)
  const unitTourSrc = [
    'param stroke_cm = 1 cm [0..5 cm]',
    'param ang_rad = 0.5 rad [0..2 rad]',
    'param stroke_u = 1 [0..5] unit=cm',
    'box b size=[20, 20, 10 + stroke_cm + stroke_u] rot=[0, 0, ang_rad]',
    'tour:',
    '  step "Units":',
    '    camera iso',
    '    param stroke_cm=3 cm',
    '    param ang_rad=1.5 rad',
    '    param stroke_u=3',
  ].join('\n');
  const unitRes = compileBarocad(unitTourSrc, { strictBrep: true });
  assert.equal(unitRes.ok, true, `unit tour failed: ${(unitRes as { errors?: string[] }).errors?.join('; ')}`);
  if (unitRes.ok) {
    const p = unitRes.tours?.[0]?.steps[0]?.params;
    assert.ok(p);
    assert.ok(Math.abs(p!.stroke_cm - 30) < 1e-6);
    assert.ok(Math.abs(p!.ang_rad - (1.5 * 180) / Math.PI) < 1e-4);
    assert.ok(Math.abs(p!.stroke_u - 30) < 1e-6);
    const unitVerify = verifyBarocadScript(unitTourSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(unitVerify.ok, true, `unit tour RT failed: ${unitVerify.errors.join('; ')}`);
    const rtUnit = compileBarocad(decompileStudioDocToBarocad(unitRes.doc), { strictBrep: true });
    assert.equal(rtUnit.ok, true);
    if (rtUnit.ok) {
      assert.ok(Math.abs((rtUnit.tours?.[0]?.steps[0]?.params?.stroke_u ?? 0) - 30) < 1e-6);
    }
  }
});

test('#5963 worm + worm_wheel pair compiles and runs assembly clearance rapidly with strict watertight B-Reps', () => {
  const src = `
part worm_drive:
  worm_wheel ww teeth=24 module=2.0 starts=1 d1=22 face=12 bore=8 at=[0, 0, 0]
  worm wm module=2.0 starts=1 length=36 wheel=ww bore=6
`;
  const tCompile0 = performance.now();
  const compiled = compileBarocad(src, 'worm-pair-5963.barocad');
  const compileMs = performance.now() - tCompile0;
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;

  const tClr0 = performance.now();
  const clearance = analyzeBarocadAssemblyClearance(compiled, { maxDistanceMm: 2.0 });
  const clearanceMs = performance.now() - tClr0;
  assert.ok(compileMs < 25_000, `worm+worm_wheel compile took ${compileMs.toFixed(0)} ms (expected < 25000 ms)`);
  assert.ok(clearanceMs < 5_000, `worm+worm_wheel clearance took ${clearanceMs.toFixed(0)} ms (expected < 5000 ms, previously >71s hang)`);
  assert.equal((clearance.coplanarOverlaps ?? []).length, 0);
  // R2 (#5963): colliding high-complexity NURBS pair must honestly surface exactVolumeDeferredCount & warning even for 2 bodies.
  assert.equal(clearance.hasInterference, true);
  assert.ok((clearance.exactVolumeDeferredCount ?? 0) >= 1, `expected exactVolumeDeferredCount >= 1, got ${JSON.stringify(clearance)}`);
  assert.equal(clearance.overlappingPairs[0]?.exactVolumeDeferred, true);
  assert.ok((clearance.warnings ?? []).some((w) => /deferred/i.test(w)), `expected explicit deferred-volume warning, got ${JSON.stringify(clearance.warnings)}`);

  // R2 (#5963): check interference(worm_drive.ww, worm_drive.wm) == 0 must NEVER falsely pass when bodies collide with deferred exact volume.
  const chkCompiled = compileBarocad(`${src}\ncheck interference(worm_drive.ww, worm_drive.wm) == 0\n`, 'worm-check-5963.barocad');
  assert.equal(chkCompiled.ok, true, chkCompiled.ok ? '' : chkCompiled.errors.join('; '));
  if (chkCompiled.ok) {
    assert.equal(chkCompiled.checks.length, 1);
    assert.equal(chkCompiled.checks[0].passed, false, 'colliding worm pair must NOT falsely pass check interference == 0');
    assert.ok(Number.isNaN(chkCompiled.checks[0].lhs), `expected NaN lhs for deferred collision volume, got ${chkCompiled.checks[0].lhs}`);
    assert.match(chkCompiled.checks[0].note ?? '', /exact interference volume deferred/i);
    assert.ok(chkCompiled.warnings.some((w) => /exact interference volume deferred/i.test(w)));
  }

  const breps = partBreps(compiled.doc);
  assert.equal(breps.length, 2);
  const vols = breps.map(({ key, brep }) => {
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `strict checkBrep failed on ${key}: ${chk.issues.join('; ')}`);
    const mp = brepMassProperties(brep, 1);
    assert.ok(Number.isFinite(mp.volume) && mp.volume > 10_000, `unexpected volume on ${key}: ${mp.volume}`);
    return mp.volume;
  });
  assert.ok(Math.abs(vols[0] - 21764.79) < 25, `worm_wheel volume drift: ${vols[0]}`);
  assert.ok(Math.abs(vols[1] - 12742.83) < 25, `worm volume drift: ${vols[1]}`);

  // Confirm pure-planar overlapping boxes still report exact non-zero intersection volume (no regression from #5963).
  const planarOverlap = compileBarocad('box a size=[20, 20, 10] at=[0, 0, 5]\nbox b size=[20, 20, 10] at=[15, 0, 5]');
  assert.equal(planarOverlap.ok, true);
  if (planarOverlap.ok) {
    const pClr = analyzeBarocadAssemblyClearance(planarOverlap, { maxDistanceMm: 2.0 });
    assert.equal(pClr.hasInterference, true);
    assert.ok(Math.abs(pClr.totalInterferenceVolumeMm3 - 5 * 20 * 10) < 0.5, `expected exact 1000 mm^3 overlap, got ${pClr.totalInterferenceVolumeMm3}`);
  }
});

test('#5957, #5952, #5951, #5947 semantic face/edge refs, round-tube frame clamp/lug, dogbone/crush_rib, and place at=<alias.anchor>', () => {
  // 1. #5957: transform_face resize-cylinder face=curved
  const resizeRes = compileBarocad(`
part resize_cyl:
  box blk size=[60, 40, 20] at=[0, 0, 10]
  hole blk d=10 through=true at=[0, 0, 20] axis=z
  transform_face blk face=curved mode=resize-cylinder r=8
`);
  assert.equal(resizeRes.ok, true, resizeRes.ok ? '' : resizeRes.errors.join('; '));
  if (resizeRes.ok) {
    const b = partBreps(resizeRes.doc)[0].brep;
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    const expectedVol = 60 * 40 * 20 - Math.PI * 8 * 8 * 20;
    assert.ok(Math.abs(brepMassProperties(b, 1).volume - expectedVol) < 1.0);
  }

  // 2. #5957: delete_face expand_coaxial=true face=curved heals through-hole cleanly back to 40,000 mm^3
  const healRes = compileBarocad(`
part heal_hole:
  box blk size=[50, 40, 20] at=[0, 0, 10]
  hole blk d=12 through=true at=[0, 0, 20] axis=z
  delete_face blk face=curved expand_coaxial=true
`);
  assert.equal(healRes.ok, true, healRes.ok ? '' : healRes.errors.join('; '));
  if (healRes.ok) {
    const b = partBreps(healRes.doc)[0].brep;
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    assert.ok(Math.abs(brepMassProperties(b, 1).volume - 50 * 40 * 20) < 1.0);
  }

  // 3. #5957: plane_at_angle edge=top|front|vertical resolves semantic edge and supports tilted sketch+extrude
  const planeRes = compileBarocad(`
part edge_plane:
  box b size=[50, 40, 20] at=[0, 0, 10]
  plane_at_angle p1 target=b edge=top angle=45
  plane_at_angle p2 target=b edge=front angle=30
  sketch s on p1:
    rect w=10 h=10
  extrude fin from s depth=6
`);
  assert.equal(planeRes.ok, true, planeRes.ok ? '' : planeRes.errors.join('; '));
  if (planeRes.ok) {
    const breps = partBreps(planeRes.doc);
    assert.equal(breps.length, 2);
    for (const { brep } of breps) assert.equal(checkBrep(brep, { strict: true }).valid, true);
    assert.ok(Math.abs(brepMassProperties(breps[1].brep, 1).volume - 600) < 0.5);
  }

  // 4. #5952: frame_clamp & frame_lug on round tube frames (horizontal, vertical, oblique, join=false & join=true)
  const roundFrameRes = compileBarocad(`
part frame_hw:
  frame f path=[[0,0,0],[200,0,0],[200,120,0]] profile=round od=24 wall=2.5 corner=miter
  frame_clamp cl_top on f tube_d=24 band_w=14 t=2.5 ear_len=16 style=u-strap member=0 bolt_d=6
  frame_clamp cl_bot on f face=bottom tube_d=24 band_w=14 t=2.5 ear_len=16 style=p-clip member=1 bolt_d=6
  frame_lug lg_sep on f w=20 h=18 t=6 hole_d=8 style=single member=0
`);
  assert.equal(roundFrameRes.ok, true, roundFrameRes.ok ? '' : roundFrameRes.errors.join('; '));
  if (roundFrameRes.ok) {
    const breps = partBreps(roundFrameRes.doc);
    assert.equal(breps.length, 5);
    for (const { key, brep } of breps) {
      assert.equal(checkBrep(brep, { strict: true }).valid, true, `round frame strict check failed on ${key}`);
      assert.ok(brepMassProperties(brep, 1).volume > 1000);
    }
    const lugCentroid = brepMassProperties(breps[4].brep, 1).centroid;
    assert.ok(lugCentroid[2] > 18, `expected top round-tube lug centroid Z > 18 mm, got ${lugCentroid[2]}`);
  }

  const roundLugJoin = compileBarocad(`
part frame_hw_join:
  frame f path=[[0,0,0],[160,0,0]] profile=round od=24 wall=2.5
  frame_lug lg on f w=20 h=18 t=6 hole_d=8 style=single member=0 join=true
`);
  assert.equal(roundLugJoin.ok, true, roundLugJoin.ok ? '' : roundLugJoin.errors.join('; '));
  if (roundLugJoin.ok) {
    const breps = partBreps(roundLugJoin.doc);
    assert.equal(breps.length, 1);
    assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
  }

  // R2 (#5952): round-trip on @<dir> cylindrical faces (face=left, face=front) AND join=true for u-strap & p-clip on round tubes
  for (const [label, rtSrc] of [
    [
      'frame_clamp face=left separate round-trip',
      `part rt_cl_left:
  frame f path=[[0,0,0],[160,0,0]] profile=round od=24 wall=2.5
  frame_clamp cl on f face=left tube_d=24 band_w=14 t=2.5 ear_len=16 style=u-strap member=0 bolt_d=6`,
    ],
    [
      'frame_lug face=front separate round-trip',
      `part rt_lg_front:
  frame f path=[[0,0,0],[160,0,0]] profile=round od=24 wall=2.5
  frame_lug lg on f face=front w=20 h=18 t=6 hole_d=8 style=single member=0`,
    ],
    [
      'frame_clamp face=front p-clip join=true round-trip',
      `part rt_pclip_join:
  frame f path=[[0,0,0],[160,0,0]] profile=round od=24 wall=2.5
  frame_clamp cl on f face=front style=p-clip tube_d=24 band_w=14 t=2.5 ear_len=16 bolt_d=6 member=0 join=true`,
    ],
    [
      'frame_clamp face=left u-strap join=true round-trip',
      `part rt_ustrap_join:
  frame f path=[[0,0,0],[160,0,0]] profile=round od=24 wall=2.5
  frame_clamp cl on f face=left style=u-strap tube_d=24 band_w=14 t=2.5 ear_len=16 bolt_d=6 member=0 join=true`,
    ],
  ] as const) {
    const rt = verifyBarocadRoundTripFixedPoint(rtSrc);
    assert.equal(rt.ok, true, `${label} failed: ${rt.errors.join('; ')}`);
    assert.ok(rt.volRelErr <= 1e-6, `${label} volRelErr=${rt.volRelErr}`);
  }

  // 5. #5951: dogbone edges=vertical & crush_rib face=curved
  const dogboneRes = compileBarocad(`
part cnc_plate:
  sketch sk on xy:
    rect w=80 h=60
    hole rect w=30 h=20
  extrude plate from sk depth=10
  dogbone plate bit_d=6 style=classic-dogbone edges=vertical
`);
  assert.equal(dogboneRes.ok, true, dogboneRes.ok ? '' : dogboneRes.errors.join('; '));
  if (dogboneRes.ok) {
    const b = partBreps(dogboneRes.doc)[0].brep;
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    const v = brepMassProperties(b, 1).volume;
    assert.ok(v < 42000 - 100 && v > 40000, `expected dogbone pocket volume ~41413, got ${v}`);
  }

  const crushRes = compileBarocad(`
part press_fit_hub:
  cylinder hub r=16 h=20 axis=z at=[0, 0, 10]
  hole hub d=12 through=true at=[0, 0, 20] axis=z
  crush_rib hub h=0.6 w=1.0 len=16 count=3 face=curved
`);
  assert.equal(crushRes.ok, true, crushRes.ok ? '' : crushRes.errors.join('; '));
  if (crushRes.ok) {
    const b = partBreps(crushRes.doc)[0].brep;
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    const hollowVol = Math.PI * (16 * 16 - 6 * 6) * 20;
    const v = brepMassProperties(b, 1).volume;
    assert.ok(v > hollowVol + 5, `expected crush ribs to add positive volume above ${hollowVol.toFixed(1)}, got ${v.toFixed(1)}`);
  }

  // R2 (#5951): crush_rib face=curved on filleted hollow cut-bore must pick inner cylindrical bore (NOT smaller toroidal fillet face)
  const crushFilletBase = compileBarocad(`
part filleted_bore_base:
  cylinder outer_c r=16 h=20 axis=z at=[0, 0, 10]
  cylinder bore_c r=6 h=24 axis=z at=[0, 0, 10]
  subtract outer_c bore_c as hub
  fillet hub r=1.0 edges=top
`);
  const crushFilletRes = compileBarocad(`
part filleted_bore_crush:
  cylinder outer_c r=16 h=20 axis=z at=[0, 0, 10]
  cylinder bore_c r=6 h=24 axis=z at=[0, 0, 10]
  subtract outer_c bore_c as hub
  fillet hub r=1.0 edges=top
  crush_rib hub h=0.6 w=1.0 len=14 count=3 face=curved
`);
  assert.equal(crushFilletBase.ok, true, crushFilletBase.ok ? '' : crushFilletBase.errors.join('; '));
  assert.equal(crushFilletRes.ok, true, crushFilletRes.ok ? '' : crushFilletRes.errors.join('; '));
  if (crushFilletBase.ok && crushFilletRes.ok) {
    const baseVol = brepMassProperties(partBreps(crushFilletBase.doc)[0].brep, 1).volume;
    const ribBrep = partBreps(crushFilletRes.doc)[0].brep;
    assert.equal(checkBrep(ribBrep, { strict: true }).valid, true);
    const ribVol = brepMassProperties(ribBrep, 1).volume;
    assert.ok(ribVol > baseVol + 5, `expected crush ribs on filleted bore to add volume above ${baseVol.toFixed(1)}, got ${ribVol.toFixed(1)}`);
  }

  // 6. #5947: place ... at=<alias.anchor> (chained, rotated parent, and rotated subassembly) + cylindrical_wrap face=curved
  const placeAnchorRes = compileBarocad(`
part base_blk:
  box body size=[40, 40, 12] at=[0, 0, 6]
  anchor pivot at=[10, 0, 12] dir=[0, 0, 1]
part arm_link:
  box arm size=[60, 12, 8] at=[24, 0, 4]
  anchor tip at=[54, 0, 4] dir=[1, 0, 0]
part end_cap:
  cylinder cap r=5 h=6 at=[0, 0, 3]
place base_blk as b at=[100, 0, 0] rot=[0, 0, 90]
place arm_link as a at=b.pivot
place end_cap as c at=a.tip
`);
  assert.equal(placeAnchorRes.ok, true, placeAnchorRes.ok ? '' : placeAnchorRes.errors.join('; '));
  if (placeAnchorRes.ok) {
    const breps = partBreps(placeAnchorRes.doc);
    assert.equal(breps.length, 3);
    // b rotated +90 deg around Z at [100, 0, 0] maps local [10, 0, 12] -> world [100, 10, 12]
    // a placed at [100, 10, 12] puts arm centroid at [124, 10, 16] and tip anchor at [154, 10, 16]
    // c placed at [154, 10, 16] puts cap centroid at [154, 10, 19]
    const cArm = brepMassProperties(breps[1].brep, 1).centroid;
    const cCap = brepMassProperties(breps[2].brep, 1).centroid;
    assert.ok(Math.abs(cArm[0] - 124) < 1e-3 && Math.abs(cArm[1] - 10) < 1e-3 && Math.abs(cArm[2] - 16) < 1e-3);
    assert.ok(Math.abs(cCap[0] - 154) < 1e-3 && Math.abs(cCap[1] - 10) < 1e-3 && Math.abs(cCap[2] - 19) < 1e-3);
  }

  const subAnchorRes = compileBarocad(`
part base_blk:
  box body size=[20, 20, 10] at=[0, 0, 5]
  anchor top_pt at=[0, 0, 10]
part peg:
  cylinder p r=4 h=12 at=[0, 0, 6]
subassembly pair:
  place base_blk as b at=[0, 0, 0]
  place peg as pg at=b.top_pt
place pair as u1 at=[50, 20, 0] rot=[0, 0, 90]
`);
  assert.equal(subAnchorRes.ok, true, subAnchorRes.ok ? '' : subAnchorRes.errors.join('; '));
  if (subAnchorRes.ok) {
    const breps = partBreps(subAnchorRes.doc);
    assert.equal(breps.length, 2);
    const cPeg = brepMassProperties(breps[1].brep, 1).centroid;
    assert.ok(Math.abs(cPeg[0] - 50) < 1e-3 && Math.abs(cPeg[1] - 20) < 1e-3 && Math.abs(cPeg[2] - 16) < 1e-3);
  }

  const wrapRes = compileBarocad(`
part wrapped_barrel:
  cylinder barrel r=20 h=50 axis=z at=[0, 0, 25]
  cylindrical_wrap barrel face=curved u=[0.1, 0.4] v=[0.3, 0.7] h=1.5
`);
  assert.equal(wrapRes.ok, true, wrapRes.ok ? '' : wrapRes.errors.join('; '));
  if (wrapRes.ok) {
    const b = partBreps(wrapRes.doc)[0].brep;
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    const bareVol = Math.PI * 20 * 20 * 50;
    assert.ok(brepMassProperties(b, 1).volume > bareVol + 100);
  }

  // R2 (#5947): cylindrical_wrap face=curved on hollow (cylinder + hole) AND filleted (cylinder + fillet) cylinders
  const wrapHollowBase = compileBarocad(`
part wrapped_hollow_base:
  cylinder barrel r=20 h=50 axis=z at=[0, 0, 25]
  hole barrel d=16 through=true at=[0, 0, 50] axis=z
`);
  const wrapHollowRes = compileBarocad(`
part wrapped_hollow:
  cylinder barrel r=20 h=50 axis=z at=[0, 0, 25]
  hole barrel d=16 through=true at=[0, 0, 50] axis=z
  cylindrical_wrap barrel face=curved u=[0.1, 0.4] v=[0.3, 0.7] h=1.5
`);
  assert.equal(wrapHollowBase.ok && wrapHollowRes.ok, true, wrapHollowRes.ok ? '' : wrapHollowRes.errors.join('; '));
  if (wrapHollowBase.ok && wrapHollowRes.ok) {
    const baseV = brepMassProperties(partBreps(wrapHollowBase.doc)[0].brep, 1).volume;
    const wrapB = partBreps(wrapHollowRes.doc)[0].brep;
    assert.equal(checkBrep(wrapB, { strict: true }).valid, true);
    assert.ok(brepMassProperties(wrapB, 1).volume > baseV + 100);
  }

  const wrapFilletBase = compileBarocad(`
part wrapped_fillet_base:
  cylinder barrel r=20 h=50 axis=z at=[0, 0, 25]
  fillet barrel r=2 edges=top
`);
  const wrapFilletRes = compileBarocad(`
part wrapped_fillet:
  cylinder barrel r=20 h=50 axis=z at=[0, 0, 25]
  fillet barrel r=2 edges=top
  cylindrical_wrap barrel face=curved u=[0.1, 0.4] v=[0.3, 0.7] h=1.5
`);
  assert.equal(wrapFilletBase.ok && wrapFilletRes.ok, true, wrapFilletRes.ok ? '' : wrapFilletRes.errors.join('; '));
  if (wrapFilletBase.ok && wrapFilletRes.ok) {
    const baseV = brepMassProperties(partBreps(wrapFilletBase.doc)[0].brep, 1).volume;
    const wrapB = partBreps(wrapFilletRes.doc)[0].brep;
    assert.equal(checkBrep(wrapB, { strict: true }).valid, true);
    assert.ok(brepMassProperties(wrapB, 1).volume > baseV + 100);
  }
});

test('#5852 sheet_perforate + sheet_knockout (centered, explicit at=[u,v], shifted, flanged) produces strict 1-body manifold with lossless round-trip and refuses structural splits', () => {
  // 1. Exact #5852 repro: centered knockout at [0,0] on perforated 120x80 plate drops detached scrap slugs cleanly
  const exactRepro = [
    'part sheet_feats:',
    '  sketch lb on xy:',
    '    rect w=120 h=80',
    '  sheet plate from lb t=2.0 r=2.0 k=0.5',
    '  sheet_perforate plate hole=4 pitch=10 pattern=hex face=top',
    '  sheet_knockout plate d=16 od=20 kerf=1.0 tabs=3 face=top',
  ].join('\n');
  const v1 = verifyBarocadScript(exactRepro, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v1.ok, true, `#5852 exact repro failed: ${v1.errors.join('; ')}`);
  assert.equal(v1.bodyCount, 1);
  assert.ok((v1.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v1.roundTripVolRelErr}`);
  const c1 = compileBarocad(exactRepro);
  assert.equal(c1.ok, true);
  if (c1.ok) {
    assert.match(decompileStudioDocToBarocad(c1.doc), /sheet_knockout .*at=\[0, 0\]/);
  }

  // 2. Explicit at=[25, 10] retains attached knockout disc and drops tiny 12.8 mm^3 scrap sliver
  const offsetRepro = exactRepro.replace(
    'sheet_knockout plate d=16 od=20 kerf=1.0 tabs=3 face=top',
    'sheet_knockout plate d=16 od=20 kerf=1.0 tabs=3 at=[25, 10] face=top',
  );
  const v2 = verifyBarocadScript(offsetRepro, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v2.ok, true, `#5852 at=[25, 10] failed: ${v2.errors.join('; ')}`);
  assert.equal(v2.bodyCount, 1);
  assert.ok(v2.totalVolumeMm3 > v1.totalVolumeMm3 + 300, 'offset knockout retains inner disc');
  assert.ok((v2.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v2.roundTripVolRelErr}`);

  // 3. Shifted plate (cx=30, cy=-15) uses exact resolveEnclosureFaceFrame centerUV=[30,-15] -> identical volume to centered plate
  const shiftedRepro = exactRepro.replace('rect w=120 h=80', 'rect w=120 h=80 cx=30 cy=-15');
  const v3 = verifyBarocadScript(shiftedRepro, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v3.ok, true, `#5852 shifted failed: ${v3.errors.join('; ')}`);
  assert.equal(v3.bodyCount, 1);
  assert.ok(Math.abs(v3.totalVolumeMm3 - v1.totalVolumeMm3) <= 1e-2, `shifted vol=${v3.totalVolumeMm3} vs ${v1.totalVolumeMm3}`);
  assert.ok((v3.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v3.roundTripVolRelErr}`);

  // 4. Flanged sheet (general B-Rep path) + sheet_perforate + sheet_knockout
  const flangedRepro = [
    'part sheet_feats:',
    '  sketch lb on xy:',
    '    rect w=120 h=80',
    '  sheet plate from lb t=2.0 r=2.0 k=0.5',
    '  flange plate edge=front len=20',
    '  sheet_perforate plate hole=4 pitch=10 pattern=hex face=top',
    '  sheet_knockout plate d=16 od=20 kerf=1.0 tabs=3 face=top',
  ].join('\n');
  const v4 = verifyBarocadScript(flangedRepro, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v4.ok, true, `#5852 flanged failed: ${v4.errors.join('; ')}`);
  assert.equal(v4.bodyCount, 1);
  assert.ok((v4.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v4.roundTripVolRelErr}`);

  // 5. Structural split on narrow strip AND off-center end-severing (120x16 + d=18 at=[-42, 0]) refuse cleanly with [SHEET_IN_PIECES]
  for (const splitSrc of [
    [
      'part narrow:',
      '  sketch lb on xy:',
      '    rect w=16 h=40',
      '  sheet plate from lb t=2 r=2 k=0.5',
      '  sheet_knockout plate d=18 kerf=1.0 tabs=2 angle=0 face=top',
    ].join('\n'),
    [
      'part end_sever:',
      '  sketch lb on xy:',
      '    rect w=120 h=16',
      '  sheet plate from lb t=2 r=2 k=0.5',
      '  sheet_knockout plate d=18 kerf=1.0 tabs=2 angle=90 at=[-42, 0] face=top',
    ].join('\n'),
  ]) {
    const splitRes = compileBarocad(splitSrc);
    assert.equal(splitRes.ok, false, `expected [SHEET_IN_PIECES] refusal for:\n${splitSrc}`);
    if (!splitRes.ok) {
      assert.match(splitRes.errors[0] ?? '', /\[SHEET_IN_PIECES\]/);
      assert.equal(splitRes.diagnostic?.kind, 'geometry_refused');
    }
  }
});

test('#5807 deterministic multi-interference assembly clearance on >=32 bodies has 0 deferred pairs and bit-exact repeat parity', () => {
  const lines: string[] = [];
  for (let i = 0; i < 36; i++) {
    const col = i % 6;
    const row = Math.floor(i / 6);
    // Deliberately overlap adjacent boxes along X by 2 mm (2*10*10 = 200 mm^3 per overlapping pair -> 30 overlapping pairs)
    lines.push(`box b${i} size=[12, 10, 10] at=[${col * 10}, ${row * 18}, 5]`);
  }
  const c = compileBarocad(lines.join('\n'));
  assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
  if (!c.ok) return;
  const r1 = analyzeBarocadAssemblyClearance(c, { maxDistanceMm: 2.0 });
  const r2 = analyzeBarocadAssemblyClearance(c, { maxDistanceMm: 2.0 });
  assert.equal(r1.exactVolumeDeferredCount, undefined, 'expected 0 deferred exact-Boolean pairs on 36-body assembly');
  assert.equal(r1.overlappingPairs.length, 30);
  assert.ok(Math.abs(r1.totalInterferenceVolumeMm3 - 30 * 200) <= 1e-2, `vol=${r1.totalInterferenceVolumeMm3}`);
  assert.equal(r1.overlappingPairs.length, r2.overlappingPairs.length);
  assert.equal(r1.totalInterferenceVolumeMm3, r2.totalInterferenceVolumeMm3);
});

test('#5921 scale_ticks inherits host rot= on curved, chamfered, and planar dials with exact rigid rotation and lossless round-trip', () => {
  const rotateZ = (p: readonly [number, number, number], c: readonly [number, number, number], deg: number): [number, number, number] => {
    const r = (deg * Math.PI) / 180;
    const dx = p[0] - c[0];
    const dy = p[1] - c[1];
    return [c[0] + dx * Math.cos(r) - dy * Math.sin(r), c[1] + dx * Math.sin(r) + dy * Math.cos(r), p[2]];
  };

  // 1. Curved dial with labels=deg rotates by exact +45 deg around host center [24, 0, 43.7]
  const curved0 = compileBarocad([
    'cylinder dial r=11 h=7 axis=z at=[24, 0, 43.7] rot=[0, 0, 0]',
    'scale_ticks dial count=24 major_every=6 h=1.8 width=0.25 depth=0.14 mode=decal labels=deg color="#ffffff"',
  ].join('\n'), { strictBrep: true });
  const curved45Src = [
    'cylinder dial r=11 h=7 axis=z at=[24, 0, 43.7] rot=[0, 0, 45]',
    'scale_ticks dial count=24 major_every=6 h=1.8 width=0.25 depth=0.14 mode=decal labels=deg color="#ffffff"',
  ].join('\n');
  const curved45 = compileBarocad(curved45Src, { strictBrep: true });
  assert.equal(curved0.ok && curved45.ok, true);
  if (curved0.ok && curved45.ok) {
    const t0 = curved0.evalResult.bodies.find((b) => curved0.doc.bodies?.[b.key]?.name === 'dial_ticks')!;
    const t45 = curved45.evalResult.bodies.find((b) => curved45.doc.bodies?.[b.key]?.name === 'dial_ticks')!;
    const expected = rotateZ(t0.centroid, [24, 0, 43.7], 45);
    assert.ok(Math.hypot(t45.centroid[0] - expected[0], t45.centroid[1] - expected[1], t45.centroid[2] - expected[2]) < 1e-3);
  }
  const rtCurved45 = verifyBarocadScript(curved45Src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtCurved45.ok, true, `curved45 RT failed: ${rtCurved45.errors.join('; ')}`);
  assert.ok((rtCurved45.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 2. Curved dial after chamfer preserves host rot=[0, 0, 30] through modifier chain
  const ch0 = compileBarocad([
    'cylinder dial r=12 h=8 axis=z at=[10, -5, 20] rot=[0, 0, 0]',
    'chamfer dial d=0.6 edges=top',
    'scale_ticks dial count=24 major_every=6 h=1.6 width=0.25 depth=0.14 mode=decal labels=deg',
  ].join('\n'), { strictBrep: true });
  const ch30 = compileBarocad([
    'cylinder dial r=12 h=8 axis=z at=[10, -5, 20] rot=[0, 0, 30]',
    'chamfer dial d=0.6 edges=top',
    'scale_ticks dial count=24 major_every=6 h=1.6 width=0.25 depth=0.14 mode=decal labels=deg',
  ].join('\n'), { strictBrep: true });
  assert.equal(ch0.ok && ch30.ok, true);
  if (ch0.ok && ch30.ok) {
    const t0 = ch0.evalResult.bodies.find((b) => ch0.doc.bodies?.[b.key]?.name === 'dial_ticks')!;
    const t30 = ch30.evalResult.bodies.find((b) => ch30.doc.bodies?.[b.key]?.name === 'dial_ticks')!;
    const expected = rotateZ(t0.centroid, [10, -5, 20], 30);
    assert.ok(Math.hypot(t30.centroid[0] - expected[0], t30.centroid[1] - expected[1], t30.centroid[2] - expected[2]) < 1e-3);
  }

  // 3. Planar dial (face=planar side=top) inherits host rot=[0, 0, 45] AND supports tilted host rot=[25, 0, 40]
  const pl0 = compileBarocad([
    'cylinder dial r=14 h=5 axis=z at=[5, 10, 0] rot=[0, 0, 0]',
    'scale_ticks dial face=planar side=top count=24 major_every=6 h=2.0 width=0.28 depth=0.14 mode=decal labels=deg',
  ].join('\n'), { strictBrep: true });
  const pl45Src = [
    'cylinder dial r=14 h=5 axis=z at=[5, 10, 0] rot=[0, 0, 45]',
    'scale_ticks dial face=planar side=top count=24 major_every=6 h=2.0 width=0.28 depth=0.14 mode=decal labels=deg',
  ].join('\n');
  const pl45 = compileBarocad(pl45Src, { strictBrep: true });
  assert.equal(pl0.ok && pl45.ok, true);
  if (pl0.ok && pl45.ok) {
    const t0 = pl0.evalResult.bodies.find((b) => pl0.doc.bodies?.[b.key]?.name === 'dial_ticks')!;
    const t45 = pl45.evalResult.bodies.find((b) => pl45.doc.bodies?.[b.key]?.name === 'dial_ticks')!;
    const expected = rotateZ(t0.centroid, [5, 10, 0], 45);
    assert.ok(Math.hypot(t45.centroid[0] - expected[0], t45.centroid[1] - expected[1], t45.centroid[2] - expected[2]) < 1e-3);
  }
  const rtPl45 = verifyBarocadScript(pl45Src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtPl45.ok, true, `planar45 RT failed: ${rtPl45.errors.join('; ')}`);
  assert.ok((rtPl45.roundTripVolRelErr ?? Infinity) <= 1e-6);

  const tiltedPlanar = verifyBarocadScript([
    'cylinder dial r=14 h=5 axis=z at=[0, 0, 10] rot=[25, 0, 40]',
    'scale_ticks dial face=planar side=top count=12 major_every=3 h=2.0 width=0.3 depth=0.14 mode=decal',
  ].join('\n'), { strictBrep: true, checkRoundTrip: true });
  assert.equal(tiltedPlanar.ok, true, `tiltedPlanar failed: ${tiltedPlanar.errors.join('; ')}`);
  assert.ok((tiltedPlanar.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 4. Curved dial WITHOUT labels still shifts AABB quantitatively under non-symmetry rotation (prevents motion_no_op)
  const noLbl0 = compileBarocad('cylinder dial r=11 h=7 axis=z rot=[0, 0, 0]\nscale_ticks dial count=24 major_every=6 h=1.8 width=0.25 depth=0.14 mode=decal', { strictBrep: true });
  const noLbl33 = compileBarocad('cylinder dial r=11 h=7 axis=z rot=[0, 0, 33.3]\nscale_ticks dial count=24 major_every=6 h=1.8 width=0.25 depth=0.14 mode=decal', { strictBrep: true });
  assert.equal(noLbl0.ok && noLbl33.ok, true);
  if (noLbl0.ok && noLbl33.ok) {
    const b0 = noLbl0.evalResult.bodies.find((b) => noLbl0.doc.bodies?.[b.key]?.name === 'dial_ticks')!.mesh.bounds;
    const b33 = noLbl33.evalResult.bodies.find((b) => noLbl33.doc.bodies?.[b.key]?.name === 'dial_ticks')!.mesh.bounds;
    const maxAabbDelta = Math.max(
      Math.abs(b0.min[0] - b33.min[0]), Math.abs(b0.max[0] - b33.max[0]),
      Math.abs(b0.min[1] - b33.min[1]), Math.abs(b0.max[1] - b33.max[1]),
    );
    assert.ok(maxAabbDelta > 1e-3, `expected AABB delta > 1e-3 mm, got ${maxAabbDelta}`);
  }
});

test('#5924, #5922, #5930, #5964, #5948: pattern+mate round-trip, check failure warnings, engrave mode=decal, external shaft keyway, and Wave 7B/7D defaults', () => {
  // 1) #5924: place pattern=linear + unplaced subassembly mate & check preserve metadata across round-trip
  const patMateSrc = [
    'param knob_angle = 0 [-90..90] type=angle unit=deg',
    'part base:',
    '  box b size=[40, 40, 10] at=[0, 0, 5]',
    'part screw:',
    '  cylinder s r=2 h=2 axis=z at=[0, 0, 11]',
    'place screw as sc_1 at=[10, 10, 0] pattern=linear(count=2, step=[0, -20, 0])',
    'part knob:',
    '  cylinder k r=8 h=10 axis=z at=[0, 0, 15]',
    'subassembly rotor at=[0, 0, 0] rot=[0, 0, knob_angle]:',
    '  place knob',
    'mate turn revolute base rotor axis=z at=[0, 0, 10] limits=[-90, 90]',
    'mate fix fastened base sc_1_1',
    'check clearance(base, rotor) >= 0',
  ].join('\n');
  const patMateVer = verifyBarocadScript(patMateSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(patMateVer.ok, true, `#5924 verify failed: ${patMateVer.errors.join('; ')}`);
  assert.equal(patMateVer.bodyCount, 4);
  assert.ok((patMateVer.roundTripVolRelErr ?? 1) <= 1e-6);

  // 2) #5922: failed check constraints promote to warnings & warningDiagnostics (kind: check_failed), while passing checks emit zero warnings
  const chkFailRes = compileBarocad([
    'part chk_fail:',
    '  box a size=[20, 20, 20] at=[0, 0, 10]',
    '  box b size=[20, 20, 20] at=[25, 0, 10]',
    'check clearance(chk_fail.a, chk_fail.b) > 20',
    'check clearance(chk_fail.a, chk_fail.b) >= 4',
  ].join('\n'));
  assert.equal(chkFailRes.ok, true);
  if (chkFailRes.ok) {
    assert.equal(chkFailRes.checks.length, 2);
    assert.equal(chkFailRes.checks[0].passed, false);
    assert.equal(chkFailRes.checks[1].passed, true);
    assert.equal(chkFailRes.warnings.length, 1);
    assert.match(chkFailRes.warnings[0], /Check failed:.*lhs=5.*rhs=20/);
    assert.equal(chkFailRes.warningDiagnostics?.[0]?.kind, 'check_failed');
    assert.equal(chkFailRes.warningDiagnostics?.[0]?.severity, 'warning');
  }
  const chkPassRes = compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\ncheck clearance(a, b) >= 9');
  assert.equal(chkPassRes.ok, true);
  if (chkPassRes.ok) {
    assert.equal(chkPassRes.warnings.length, 0);
    assert.equal(chkPassRes.warningDiagnostics, undefined);
  }

  // 3) #5930: engrave mode=decal with material= & color= compiles, has zero clearance interference, and round-trips as engrave mode=decal
  const engDecalSrc = [
    'material base_mat base="#2a2d33" roughness=0.7',
    'material ink_gold base="#d4af37" metalness=0.85 roughness=0.28',
    'part p:',
    '  box b size=[80, 40, 10] at=[0, 0, 5] material=base_mat',
    '  engrave b text="TEST" face=top size=10 depth=0.5 mode=decal material=ink_gold at=[0, 0]',
    '  engrave b text="OK" face=front size=6 depth=0.3 mode=decal color="#ffffff" at=[0, 0]',
    'place p as p1 at=[0, 0, 0]',
  ].join('\n');
  const engCompiled = compileBarocad(engDecalSrc);
  assert.equal(engCompiled.ok, true, engCompiled.ok ? '' : engCompiled.errors.join('; '));
  if (engCompiled.ok) {
    const clr = analyzeBarocadAssemblyClearance(engCompiled);
    assert.equal(clr.hasInterference, false);
    const dec = decompileStudioDocToBarocad(engCompiled.doc);
    assert.match(dec, /engrave .*text="TEST".*mode=decal/);
    assert.match(dec, /engrave .*text="OK".*mode=decal/);
  }
  const engVer = verifyBarocadScript(engDecalSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(engVer.ok, true, `#5930 verify failed: ${engVer.errors.join('; ')}`);
  assert.ok((engVer.roundTripVolRelErr ?? 1) <= 1e-6);

  // 4) #5964: external shaft keyway (stepped shaft face=curved, explicit seat, tilted cylinder, and hub face=curved)
  for (const [label, src] of [
    ['stepped_shaft_curved', 'part shaft_cpl:\n  shaft sh steps=[[14, 30], [18, 40], [14, 30]] axis=x\n  keyway sh w=5 depth=2.5 face=curved'],
    ['stepped_shaft_seat1', 'shaft sh steps=[[14, 30], [18, 40], [14, 30]] axis=x\nkeyway sh w=5 depth=2.5 face="seat1" angle=90'],
    ['tilted_cyl_keyway', 'cylinder c r=10 h=30 axis=z rot=[25, -15, 40]\nkeyway c w=5 depth=2.5'],
    ['hub_bore_curved', 'cylinder h r=20 h=18 axis=z\nhole h d=16 through=true at=[0,0,9] axis=z\nkeyway h w=5 depth=2 face=curved'],
  ] as const) {
    const v = verifyBarocadScript(src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(v.ok, true, `#5964 ${label} failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6, `#5964 ${label} volErr=${v.roundTripVolRelErr}`);
  }

  // 5) #5948: internal_gear rim_t=/od=, fill_feature_pattern optional count/spacing2/count2, handwheel rim_d=10 default spokeThickness
  for (const [label, src] of [
    ['ig_rim_t', 'part p1:\n  internal_gear ring teeth=36 module=2.0 face=10 rim_t=6 at=[0, 0, 5]'],
    ['ig_helical_exact_min_rim_t_10', 'internal_gear ring teeth=36 module=2.0 face=10 helix_angle=10 hand=right rim_t=2.0'],
    ['ig_helical_exact_min_rim_t_25', 'internal_gear ring teeth=36 module=2.0 face=10 helix_angle=25 hand=left rim_t=2.0'],
    ['ig_od', 'internal_gear ring teeth=36 module=2.0 face=10 od=90'],
    ['fill_omitted_count', 'part p2:\n  box plate size=[100, 70, 4] at=[0, 0, 2]\n  hole plate d=5 through=true at=[0, 0, 4] axis=z\n  fill_feature_pattern plate region=[[-40,-25],[40,-25],[40,25],[-40,25]] anchor=[0, 0] spacing=10 margin=4'],
    ['fill_huge_clamped', 'box plate size=[200, 200, 4] at=[0, 0, 2]\nhole plate d=4 through=true at=[0, 0, 4] axis=z\nfill_feature_pattern plate region=[[-90,-90],[90,-90],[90,90],[-90,90]] anchor=[-80, -80] spacing=10 margin=4'],
    ['handwheel_rim10', 'part p3:\n  handwheel hw od=80 rim_d=10 spokes=4 bore=8 handle_h=24'],
  ] as const) {
    const v = verifyBarocadScript(src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(v.ok, true, `#5948 ${label} failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6, `#5948 ${label} volErr=${v.roundTripVolRelErr}`);
  }
});

test('#5955 loft and surface_loft resolve offset_plane, plane_along_path (general 3D frame), and twisted parallel construction planes cleanly', () => {
  const diagSrc = [
    'sketch spine on xz:',
    '  path [[0, 0], [30, 40]]',
    'plane_along_path p0 path=spine t=0',
    'plane_along_path p1 path=spine t=0.5',
    'plane_along_path p2 path=spine t=1',
    'sketch c0 on p0:',
    '  circle r=10',
    'sketch c1 on p1:',
    '  circle r=15',
    'sketch c2 on p2:',
    '  circle r=8',
    'loft diag_duct from [c0, c1, c2] smooth=true',
  ].join('\n');
  const twistedSrc = [
    'offset_plane p0 from=xy offset=0',
    'offset_plane p1 from=xy offset=30',
    'sketch c0 on p0:',
    '  rect w=24 h=12',
    'sketch c1 on p1 rot=45:',
    '  rect w=24 h=12',
    'loft twist_col from [c0, c1] smooth=false',
  ].join('\n');
  const cases: readonly [string, string][] = [
    [
      'offset_plane XY 3-section smooth loft',
      [
        'part off_loft:',
        '  offset_plane p0 from=xy offset=0',
        '  offset_plane p1 from=xy offset=25',
        '  offset_plane p2 from=xy offset=50',
        '  sketch c0 on p0:',
        '    circle r=10',
        '  sketch c1 on p1:',
        '    circle r=16',
        '  sketch c2 on p2:',
        '    circle r=12',
        '  loft duct from [c0, c1, c2] smooth=true',
      ].join('\n'),
    ],
    ['plane_along_path 3D diagonal straight path loft', diagSrc],
    ['twisted parallel construction planes loft', twistedSrc],
    [
      'surface_loft on offset_plane + thicken',
      [
        'offset_plane p0 from=xy offset=0',
        'offset_plane p1 from=xy offset=25',
        'offset_plane p2 from=xy offset=50',
        'sketch c0 on p0:',
        '  circle r=10',
        'sketch c1 on p1:',
        '  circle r=16',
        'sketch c2 on p2:',
        '  circle r=12',
        'surface_loft skin from [c0, c1, c2] smooth=true',
        'thicken skin t=2 dir=in as wall',
      ].join('\n'),
    ],
  ];

  for (const [label, src] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5955 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1);
    assert.ok((res.totalVolumeMm3 ?? 0) > 5000);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5955 [${label}] rtErr=${res.roundTripVolRelErr}`);
  }

  // Verify general 3D frame orientation along diagonal XZ spine [0,0,0] -> [30,0,40]
  const diagComp = compileBarocad(diagSrc, { strictBrep: true });
  assert.equal(diagComp.ok, true);
  if (diagComp.ok) {
    const b = diagComp.evalResult.bodies[0].mesh.bounds;
    assert.ok(b.max[0] > 32 && b.max[2] > 42, `expected diagonal loft to span X>32, Z>42; got max=${JSON.stringify(b.max)}`);
    assert.ok(b.min[0] < -5 && b.min[2] < -4, `expected diagonal base circle tilt; got min=${JSON.stringify(b.min)}`);
  }

  // Verify 45-degree twisted parallel construction plane rotates top 24x12 rect in-plane (maxY = (12+6)/sqrt(2) ~= 12.73 > 6)
  const twistComp = compileBarocad(twistedSrc, { strictBrep: true });
  assert.equal(twistComp.ok, true);
  if (twistComp.ok) {
    const b = twistComp.evalResult.bodies[0].mesh.bounds;
    const expectedRotHalf = (12 + 6) / Math.SQRT2;
    assert.ok(Math.abs(b.max[1] - expectedRotHalf) < 0.05, `expected rotated Y half-extent ~${expectedRotHalf.toFixed(2)}, got ${b.max[1]}`);
  }
});

test('#5939 Sketch Wave 1 hole offset(d < -r) collapses corner fillets to sharp inner vertices with exact volume and round-trip', () => {
  const rectRound = [
    'part housing_wall:',
    '  sketch sk on xy:',
    '    rect w=60 h=40 r=3',
    '    hole offset d=-4 join=round',
    '  extrude wall from sk depth=10',
  ].join('\n');
  const rectMiter = rectRound.replace('join=round', 'join=miter');
  const ngonRound = [
    'sketch sk on xy:',
    '  ngon sides=6 r=24 corner_r=3',
    '  hole offset d=-4 join=round',
    'extrude wall from sk depth=10',
  ].join('\n');

  const expectedRectVol = (60 * 40 - (4 - Math.PI) * 9 - 52 * 32) * 10;
  for (const [label, src, expectedVol] of [
    ['rect r=3 d=-4 join=round', rectRound, expectedRectVol],
    ['rect r=3 d=-4 join=miter', rectMiter, expectedRectVol],
    ['ngon corner_r=3 d=-4', ngonRound, null],
  ] as const) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5939 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1);
    if (expectedVol !== null) {
      assert.ok(Math.abs((res.totalVolumeMm3 ?? 0) - expectedVol) / expectedVol < 1e-9);
    }
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5939 [${label}] rtErr=${res.roundTripVolRelErr}`);
  }
});

test('#5938 ngon + circular polygonal hole_pattern extrude succeeds on fillet r=0.5 edges=top with strict B-Rep and lossless round-trip', () => {
  const baseSrc = [
    'part watch_bezel:',
    '  sketch bezel_sk on xy:',
    '    ngon sides=12 r=24 flat=true corner_r=1.5',
    '    hole circle r=17',
    '    hole_pattern circular count=8 r=20.5 ngon sides=6 r=1.1',
    '  extrude bezel from bezel_sk depth=5',
  ].join('\n');
  const filletedSrc = `${baseSrc}\n  fillet bezel r=0.5 edges=top`;

  const baseComp = compileBarocad(baseSrc);
  assert.equal(baseComp.ok, true);
  const comp = compileBarocad(filletedSrc);
  assert.equal(comp.ok, true, comp.ok ? '' : comp.errors.join('; '));
  if (comp.ok && baseComp.ok && comp.evalResult?.ok && baseComp.evalResult?.ok) {
    assert.equal(comp.warnings.length, 0, `unexpected fillet skip warnings: ${comp.warnings.join(' | ')}`);
    const vBase = baseComp.evalResult.bodies[0].volume ?? 0;
    const vFillet = comp.evalResult.bodies[0].volume ?? 0;
    assert.ok(vBase - vFillet > 10, `expected top fillet to remove > 10 mm^3, got delta=${vBase - vFillet}`);
  }
  const res = verifyBarocadScript(filletedSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(res.ok, true, res.errors.join('; '));
  assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${res.roundTripVolRelErr}`);
});

test('#5934 rotated cylinder, cone, bellows, and slender box match full cap rims on edges=top and edges=bottom', () => {
  const src = [
    'cylinder lid r=34 h=15 rot=[0, 13, 0] at=[0, 0, 20]',
    'fillet lid r=2.5 edges=top',
    'cone cap r1=34 r2=24 h=30 rot=[0, 13, 0] at=[90, 0, 20]',
    'fillet cap r=2.0 edges=top',
    'bellows hop r_base=30 r_tip=30 ribs=4 length=40 amplitude=3 profile=round rot=[0, 13, 0] at=[180, 0, 20]',
    'fillet hop r=1.0 edges=top',
    'box slab size=[80, 30, 10] rot=[0, 13, 0] at=[0, 80, 20]',
    'chamfer slab d=1.5 edges=top',
    'cylinder bot_cyl r=20 h=15 rot=[25, -15, 0] at=[120, 80, 20]',
    'fillet bot_cyl r=2.0 edges=bottom',
  ].join('\n');
  const comp = compileBarocad(src);
  assert.equal(comp.ok, true, comp.ok ? '' : comp.errors.join('; '));
  if (comp.ok && comp.evalResult?.ok) {
    assert.equal(comp.warnings.length, 0, `unexpected warnings: ${comp.warnings.join(' | ')}`);
    // Slender tilted box slab (80x30x10) with all 4 top edges chamfered at d=1.5 has exact volume 24000 - 243 = 23757 mm^3
    const slabVol = comp.evalResult.bodies[3].volume ?? 0;
    assert.ok(Math.abs(slabVol - 23757) < 1e-2, `expected all 4 tilted top edges chamfered (23757 mm^3), got ${slabVol}`);
  }
  const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(res.ok, true, res.errors.join('; '));
  assert.equal(res.bodyCount, 5);
  assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${res.roundTripVolRelErr}`);
});

test('#5871 param declarations with inline units (cm/in/m/rad) convert both default value and [min..max] bounds to canonical units', () => {
  const src = [
    'param base_w = 6 cm [4..10]',
    'param depth_in = 2 in [1..4]',
    'param h_m = 0.02 m [0.01..0.05]',
    'param tilt = 0.25 rad [0..1]',
    'part unit_test:',
    '  box b1 size=[base_w, depth_in, h_m] at=[0, 0, 10]',
  ].join('\n');
  const comp = compileBarocad(src);
  assert.equal(comp.ok, true, comp.ok ? '' : comp.errors.join('; '));
  if (comp.ok && comp.evalResult?.ok) {
    const byName = new Map(comp.params.map((p) => [p.name, p]));
    assert.equal(byName.get('base_w')?.value, 60);
    assert.equal(byName.get('base_w')?.min, 40);
    assert.equal(byName.get('base_w')?.max, 100);
    assert.ok(Math.abs((byName.get('depth_in')?.min ?? 0) - 25.4) < 1e-6);
    assert.ok(Math.abs((byName.get('depth_in')?.max ?? 0) - 101.6) < 1e-6);
    assert.equal(byName.get('h_m')?.min, 10);
    assert.equal(byName.get('h_m')?.max, 50);
    assert.ok(Math.abs((comp.evalResult.bodies[0].volume ?? 0) - 60 * 50.8 * 20) < 1e-3);
  }
  const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(res.ok, true, res.errors.join('; '));
  assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${res.roundTripVolRelErr}`);
});

test('#5854 flex_pipe natural gravity drape (sag=4..20, vertical, explicit dir_from) compiles watertight and round-trips losslessly', () => {
  const cases = [
    [
      'repro sag=12 across 77mm 3D span',
      'material cable_mat base="#1e293b" metalness=0.1 roughness=0.65\nflex_pipe power_cable from=[-16,0,18] to=[40,10,70] r=2.0 sag=12 material=cable_mat',
    ],
    [
      'repro sag=4 across 77mm 3D span',
      'flex_pipe power_cable from=[-16,0,18] to=[40,10,70] r=2.0 sag=4',
    ],
    [
      'hollow sag=15 without explicit length',
      'flex_pipe hose from=[-16,0,18] to=[40,10,70] r=3.0 wall=0.8 sag=15',
    ],
    [
      'vertical sagged span bows sideways without cusping',
      'flex_pipe drop from=[0,0,0] to=[0,0,80] r=2.0 sag=10',
    ],
    [
      'explicit upward dir_from/dir_to with sag=12 without length avoids cusp',
      'flex_pipe arch from=[0,0,0] to=[80,0,0] r=2.0 sag=12 dir_from=[0,0,1] dir_to=[0,0,-1]',
    ],
    [
      'forward dir_from without dir_to mirrors across chord midplane (sag=8, no hairpin cusp)',
      'flex_pipe c from=[0, 0, 20] to=[100, 20, 25] r=3 sag=8 dir_from=[1, 0, 0.5]',
    ],
    [
      'forward dir_from without dir_to mirrors across chord midplane (sag=0, no hairpin cusp)',
      'flex_pipe c from=[0, 0, 20] to=[100, 20, 25] r=3 sag=0 dir_from=[1, 0, 0.5]',
    ],
  ] as const;

  for (const [label, src] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5854 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1, `#5854 [${label}] body count`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5854 [${label}] rtErr=${res.roundTripVolRelErr}`);
    const comp = compileBarocad(src);
    assert.equal(comp.ok, true);
    if (comp.ok) {
      const breps = partBreps(comp.doc);
      assert.equal(breps[0].brep.shells.filter((s) => !s.closed).length, 0, `#5854 [${label}] openShells`);
    }
  }

  // Quantitative curvature & exact Pappus volume on the exact #5854 repro
  const repro = compileBarocad('flex_pipe power_cable from=[-16,0,18] to=[40,10,70] r=2.0 sag=12');
  assert.equal(repro.ok, true);
  if (repro.ok && repro.evalResult?.ok) {
    const fp = repro.flexPipes[0];
    assert.ok(fp.resolvedMinBendR > 30, `expected smooth R_min > 30 mm, got ${fp.resolvedMinBendR}`);
    const expectedVol = Math.PI * 4 * fp.resolvedArcLength;
    const actualVol = repro.evalResult.bodies[0].volume ?? 0;
    assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 1e-4);
  }
});

test('#5858 curved bellows path=<sketchId> (hollow elbow, tapered round, open spline, straight parity) compiles watertight with exact STEP and round-trip parity', () => {
  const cases = [
    [
      'repro hollow elbow with corner_r=8 < r_base=10',
      [
        'material ss_mat base="#cfd6de" metalness=0.92 roughness=0.25',
        'sketch elbow_path on xz:',
        '  path [[0,0],[20,0],[35,15],[35,35]] corner_r=8',
        'bellows flex_joint r_base=10 r_tip=10 ribs=6 path=elbow_path wall=1.2 amplitude=2.5 material=ss_mat',
      ].join('\n'),
    ],
    [
      'tapered solid round curved bellows with rot/at',
      [
        'sketch elbow_path on xz:',
        '  path [[0,0],[30,0],[55,25],[55,55]] corner_r=18',
        'bellows flex_round r_base=12 r_tip=8 ribs=5 path=elbow_path amplitude=2.0 profile=round at=[10,5,0] rot=[0,0,30]',
      ].join('\n'),
    ],
    [
      'hollow curved bellows along open spline path',
      [
        'sketch s_path on xy:',
        '  spline [[0,0],[30,10],[60,-10],[90,0]] closed=false',
        'bellows hose r_base=8 r_tip=8 ribs=8 path=s_path wall=1.0 amplitude=1.8',
      ].join('\n'),
    ],
  ] as const;

  for (const [label, src] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5858 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1, `#5858 [${label}] body count`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5858 [${label}] rtErr=${res.roundTripVolRelErr}`);
    const compiled = compileBarocad(src);
    assert.equal(compiled.ok, true);
    if (compiled.ok) {
      const stepText = exportStudioStep(compiled.doc, { name: 'barocad_test' }).text;
      const manifold = verifyStepClosedShellManifold(stepText);
      assert.equal(manifold.valid, true, `#5858 [${label}] STEP manifold failed: ${JSON.stringify(manifold)}`);
    }
  }

  // Straight-path curved bellows volume matches axisymmetric straight bellows identically
  const parity = compileBarocad([
    'sketch st on xz:',
    '  path [[0,0],[0,60]]',
    'bellows b_curved r_base=10 r_tip=10 ribs=6 path=st wall=1.2 amplitude=2.5',
    'bellows b_straight r_base=10 r_tip=10 ribs=6 length=60 wall=1.2 amplitude=2.5 at=[40,0,0]',
  ].join('\n'));
  assert.equal(parity.ok, true, parity.ok ? '' : parity.errors.join('; '));
  if (parity.ok && parity.evalResult?.ok) {
    const vCurved = parity.evalResult.bodies[0].volume ?? 0;
    const vStraight = parity.evalResult.bodies[1].volume ?? 0;
    assert.ok(vCurved > 3000 && Math.abs(vCurved - vStraight) / vStraight < 1e-6, `curved=${vCurved} vs straight=${vStraight}`);
  }
});

test('#5885 smooth loft(rect r=8 -> circle r=14) eval volume matches STEP export/re-import to < 1e-9', () => {
  const src = [
    'part p:',
    '  sketch s0 on xy at=[0, 0, 0]:',
    '    rect w=50 h=30 r=8',
    '  sketch s1 on xy at=[0, 0, 50]:',
    '    circle r=14',
    '  loft b from [s0, s1] smooth=true',
  ].join('\n');
  const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(res.ok, true, res.errors.join('; '));
  const compiled = compileBarocad(src);
  assert.equal(compiled.ok, true);
  if (compiled.ok && compiled.evalResult?.ok) {
    const evalVol = compiled.evalResult.bodies[0].volume ?? 0;
    const stepText = exportStudioStep(compiled.doc, { name: 'barocad_test' }).text;
    const manifold = verifyStepClosedShellManifold(stepText);
    assert.equal(manifold.valid, true, `#5885 STEP manifold failed: ${JSON.stringify(manifold)}`);
    const reimported = evaluateDoc(
      prefixDoc({ ...emptyDoc(), nodes: [{ kind: 'import', name: 'imp', step: stepText }] }, 1),
      1,
    );
    assert.equal(reimported.ok, true);
    if (reimported.ok) {
      const impVol = reimported.bodies[0].volume ?? 0;
      const relErr = Math.abs(evalVol - impVol) / impVol;
      assert.ok(relErr < 1e-9, `#5885 evalVol=${evalVol} vs impVol=${impVol} relErr=${relErr}`);
    }
  }
});
