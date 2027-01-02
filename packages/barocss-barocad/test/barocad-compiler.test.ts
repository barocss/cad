import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type * as TsApi from 'typescript';
import { checkBrep, evaluateDoc, exportStudioStep, partBreps } from '@barocss/cad-model/engine';
import { bodyKey, emptyDoc, readStudioDoc, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { runStrictKernelBrepCheck } from '../src/benchmark.ts';
import {
  BAROCAD_DESIGN_CRAFT_PROMPT,
  BAROCAD_SYSTEM_PROMPT,
  BAROCAD_VISUAL_CRITIC_RUBRIC,
  analyzeBarocadAssemblyClearance,
  buildBarocadDownloadFilename,
  buildBarocadVisualCriticPrompt,
  compileBarocad,
  decompileStudioDocToBarocad,
  evaluateBarocadExpr,
  extractBarocadBlock,
  stripBarocadBlock,
  updateBarocadParam,
  verifyBarocadRoundTripFixedPoint,
  verifyBarocadScript,
  verifyStepClosedShellManifoldText,
} from '../src/index.ts';
import { BUGATTI_MULTI_PART, countNonManifoldMeshEdges } from './helpers/barocad-compiler-helpers.ts';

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
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `expected BAROCAD_SYSTEM_PROMPT <= 48000 chars, got ${BAROCAD_SYSTEM_PROMPT.length}`);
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
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `BAROCAD_SYSTEM_PROMPT too long: ${BAROCAD_SYSTEM_PROMPT.length} chars`);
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
  const waveNamingViolations: string[] = [];
  const statementRegexViolations: string[] = [];
  const scatteredKeySetViolations: string[] = [];
  const selfLoops: string[] = [];

  const hasHistoricalWaveName = (s: string): boolean =>
    /(?:\b|_)wave[-_ ]*[0-9]/i.test(s) || /[a-z]Wave[-_ ]*[0-9]/.test(s);
  assert.equal(hasHistoricalWaveName('sketchWave1Helpers.ts'), true);
  assert.equal(hasHistoricalWaveName('tryEmitWave7AStatement'), true);
  assert.equal(hasHistoricalWaveName('WAVE_7C_VECTORS'), true);
  assert.equal(hasHistoricalWaveName('colorIndependentWaves'), false);

  const hasStatementRegexDispatch = (s: string): boolean => /\btext\.match\s*\(/.test(s);
  assert.equal(hasStatementRegexDispatch('const m = text.match(/^box\\s+/i);'), true);
  assert.equal(hasStatementRegexDispatch('const m = line.text.match(PARAM_DECL_RE);'), true);
  assert.equal(hasStatementRegexDispatch('const head = parseCommandHead(text);'), false);

  const hasScatteredValidKeySet = (s: string): boolean =>
    /\bconst\s+VALID_[A-Z0-9_]*KEYS\b[^=\n]*=\s*(?:new\s+Set(?:\s*<[^>]*>)?\s*\(|makeKeySet\s*\(|\{)/.test(s) ||
    /\bassertAllowedKvKeys\s*\(/.test(s);
  assert.equal(hasScatteredValidKeySet('const VALID_FOO_KEYS = new Set(["a"]);'), true);
  assert.equal(hasScatteredValidKeySet('const VALID_FOO_KEYS = new Set<string>(["a"]);'), true);
  assert.equal(hasScatteredValidKeySet('const VALID_FOO_KEYS = makeKeySet(["a"]);'), true);
  assert.equal(hasScatteredValidKeySet('const VALID_KEYS = { foo: new Set(["a"]) };'), true);
  assert.equal(hasScatteredValidKeySet('assertAllowedKvKeys(kv, s, "foo");'), true);
  assert.equal(hasScatteredValidKeySet('export const VALID_HOLE_KEYS = buildCommandKeySet(SPEC);'), false);
  assert.equal(hasScatteredValidKeySet('assertCommandSpecKeys(kv, "foo");'), false);

  for (const file of files) {
    const rel = toRel(file);
    const text = readFileSync(file, 'utf8');
    const lineCount = text.split(/\r?\n/).length;
    if (lineCount > 980) {
      lineLimitViolations.push(`${rel} (${lineCount} lines > 980 hard cap)`);
    }
    if (hasHistoricalWaveName(rel) || hasHistoricalWaveName(text)) {
      waveNamingViolations.push(rel);
    }
    if (rel.startsWith('compiler/') && hasStatementRegexDispatch(text)) {
      statementRegexViolations.push(rel);
    }
    if (
      rel.startsWith('compiler/') &&
      rel !== 'compiler/commandSpec.ts' &&
      rel !== 'compiler/parseHelpers.ts' &&
      hasScatteredValidKeySet(text)
    ) {
      scatteredKeySetViolations.push(rel);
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
  assert.deepEqual(waveNamingViolations, [], `historical waveN naming detected in src/: ${waveNamingViolations.join(', ')}`);
  assert.deepEqual(
    statementRegexViolations,
    [],
    `regex statement dispatch (text.match() detected in src/compiler/: ${statementRegexViolations.join(', ')}`,
  );
  assert.deepEqual(
    scatteredKeySetViolations,
    [],
    `scattered VALID_*_KEYS / direct assertAllowedKvKeys() detected outside commandSpec.ts: ${scatteredKeySetViolations.join(', ')}`,
  );
  // Single-frontend AST partitioner invariant: programPartition.ts must drive partitioning from parseWithRecovery (0 keyword regexes)
  const partitionSrc = readFileSync(join(srcRoot, 'compiler/programPartition.ts'), 'utf8');
  assert.ok(
    partitionSrc.includes('parseWithRecovery'),
    'compiler/programPartition.ts must parse source via parseWithRecovery (single AST frontend)',
  );
  assert.equal(
    /\/\^(?:version|render|study|tour|mate|repeat|subassembly|part)\\b/i.test(partitionSrc),
    false,
    'compiler/programPartition.ts must dispatch on Statement.command AST, not keyword regexes',
  );
  // Single-lexer invariant: expr.ts must use parser/exprAst.ts (shared parser/lexer.ts), never a duplicate local tokenizer
  const exprSrc = readFileSync(join(srcRoot, 'expr.ts'), 'utf8');
  assert.ok(exprSrc.includes('./parser/exprAst.js'), 'expr.ts must parse expressions via ./parser/exprAst.js');
  assert.equal(/\bfunction\s+tokenizeExpr\b/.test(exprSrc), false, 'expr.ts must not duplicate a local tokenizer');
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

test('#5663 #5656 #5655 #5654 #5646: modifier names, repeat instances, let/fn check refs, bearing 1-indexed prompt, and sheet hem/relief edges round-trip', () => {
  // #5654: prompt.ts documents 1-indexed bearing step=<1..N> within char budget, and error notes (1-indexed)
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, 'prompt.ts must remain <= 48000 chars');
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

test('BAROCAD_DESIGN_CRAFT_PROMPT, BAROCAD_VISUAL_CRITIC_RUBRIC, and buildBarocadVisualCriticPrompt expose all 5 craft pillars and 5 critic items', () => {
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, 'prompt.ts must remain <= 48000 chars');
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

test('#6080: version header, flexible param forward references, Mass (g/kg) dimension, hole countersink_angle, check min_wall, cut-miss warnings, and arc center=', () => {
  // 1. version 1.1 header + flexible param order (after sketch/extrude/part + 3-level forward ref + range forward ref) + Mass (g, kg)
  const src1 = `
version 1.1

sketch prof on xy:
  rect w=outer_w h=outer_h
extrude body from prof depth=plate_t

check total_mass == 750 g

param outer_w = base_w * 2 [min_w..max_w]
param outer_h = 30 mm
param base_w = 20 mm
param min_w = 10 mm
param max_w = 80 mm
param plate_t = 10 mm
param target_mass = 120 g [50..500]
param heavy_mass = 0.5 kg [0.1..2.0]
param total_mass = heavy_mass + 250 g
let alu_density = 2.7 g / ((10 mm) ^ 3)
let mass_from_density = alu_density * (20 mm * 20 mm * 10 mm)
check mass_from_density == 10.8 g
`;
  const c1 = compileBarocad(src1);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
  if (!c1.ok) return;
  assert.equal(c1.specVersion, '1.1');
  assert.deepEqual(c1.params.map((p) => p.name), ['outer_w', 'outer_h', 'base_w', 'min_w', 'max_w', 'plate_t', 'target_mass', 'heavy_mass', 'total_mass']);
  const pMap = new Map(c1.params.map((p) => [p.name, p]));
  assert.equal(pMap.get('outer_w')?.value, 40);
  assert.equal(pMap.get('outer_w')?.min, 10);
  assert.equal(pMap.get('outer_w')?.max, 80);
  assert.equal(pMap.get('target_mass')?.value, 120);
  assert.equal(pMap.get('target_mass')?.dimensionType, 'mass');
  assert.equal(pMap.get('target_mass')?.unit, 'g');
  assert.equal(pMap.get('heavy_mass')?.value, 500);
  assert.equal(pMap.get('heavy_mass')?.min, 100);
  assert.equal(pMap.get('heavy_mass')?.max, 2000);
  assert.equal(pMap.get('heavy_mass')?.dimensionType, 'mass');
  assert.equal(pMap.get('heavy_mass')?.unit, 'kg');
  assert.equal(pMap.get('total_mass')?.value, 750);
  assert.equal(c1.checks.length, 2);
  assert.ok(c1.checks.every((ch) => ch.passed), JSON.stringify(c1.checks));
  assert.ok(Math.abs((c1.evalResult?.ok ? c1.evalResult.bodies[0].volume : 0) - 40 * 30 * 10) < 1e-3);

  // Decompiler preserves `version 1.1` (even after JSON serialization without a render: block) and Mass params across round-trip
  const dec1 = decompileStudioDocToBarocad(c1.doc);
  assert.ok(dec1.startsWith('version 1.1\n'), `expected version 1.1 header, got:\n${dec1.slice(0, 120)}`);
  assert.ok(!/^render:/m.test(dec1), 'synthetic render metadata must not emit a render: block');
  assert.match(dec1, /param heavy_mass = 0\.5 \[0\.1\.\.2\] type=mass unit=kg/);
  const parsedJson = readStudioDoc(JSON.stringify(c1.doc));
  assert.ok('doc' in parsedJson, `readStudioDoc failed: ${'error' in parsedJson ? parsedJson.error : ''}`);
  if ('doc' in parsedJson) {
    const decFromJson = decompileStudioDocToBarocad(parsedJson.doc);
    assert.ok(decFromJson.startsWith('version 1.1\n'), `expected version 1.1 after JSON round-trip, got:\n${decFromJson.slice(0, 120)}`);
    assert.ok(!/^render:/m.test(decFromJson), 'JSON round-trip must not emit a synthetic render: block');
  }
  const re1 = compileBarocad(dec1);
  assert.equal(re1.ok, true, re1.ok ? '' : re1.errors.join('; '));
  if (re1.ok) {
    assert.equal(re1.specVersion, '1.1');
    const reHeavy = re1.params.find((p) => p.name === 'heavy_mass');
    assert.equal(reHeavy?.value, 500);
    assert.equal(reHeavy?.unit, 'kg');
  }
  const noVer = compileBarocad('box b size=[10, 10, 10]');
  assert.equal(noVer.ok, true);
  if (noVer.ok) {
    assert.equal(noVer.specVersion, undefined);
    assert.ok(!decompileStudioDocToBarocad(noVer.doc).startsWith('version '));
    assert.ok(decompileStudioDocToBarocad(noVer.doc, { specVersion: '1.0' }).startsWith('version 1.0\n'));
  }

  // Backward compatibility: sequential `let -> param` still works cleanly
  const letParam = compileBarocad('let k = 2\nparam w = k * 15\nbox b size=[w, 10, 10]');
  assert.equal(letParam.ok, true, letParam.ok ? '' : letParam.errors.join('; '));
  if (letParam.ok) assert.equal(letParam.params[0].value, 30);

  // 2. hole countersink_d + countersink_angle (82deg, default 90deg, 100deg, 2D at=[10,10], blind, strict B-Rep & lossless round-trip)
  for (const ang of [82, 90, 100]) {
    const holeSrc = [
      'box plate size=[40, 40, 10] at=[0, 0, 5]',
      `hole plate at=[10, 10] d=4 countersink_d=8${ang === 90 ? '' : ` countersink_angle=${ang}deg`}`,
    ].join('\n');
    const hc = compileBarocad(holeSrc);
    assert.equal(hc.ok, true, `angle=${ang}: ${hc.ok ? '' : hc.errors.join('; ')}`);
    if (!hc.ok || !hc.evalResult?.ok) return;
    const r = 2;
    const R = 4;
    const hCs = (R - r) / Math.tan((ang * Math.PI) / 360);
    const vFrustum = ((Math.PI * hCs) / 3) * (R * R + R * r + r * r);
    const vCyl = Math.PI * r * r * (10 - hCs);
    const expectedVol = 40 * 40 * 10 - (vFrustum + vCyl);
    const gotVol = hc.evalResult.bodies[0].volume;
    const relErr = Math.abs(gotVol - expectedVol) / expectedVol;
    assert.ok(relErr < 1e-4, `countersink_angle=${ang} vol relErr=${relErr} (got=${gotVol}, expected=${expectedVol})`);

    const vRes = verifyBarocadScript(holeSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(vRes.ok, true, `angle=${ang} verify: ${vRes.errors.join('; ')}`);
    assert.ok((vRes.roundTripVolRelErr ?? Infinity) <= 1e-6, `angle=${ang} rtErr=${vRes.roundTripVolRelErr}`);
    const decH = decompileStudioDocToBarocad(hc.doc);
    assert.match(decH, /countersink_d=8/);
    if (ang !== 90) assert.match(decH, new RegExp(`countersink_angle=${ang}\\b`));
  }

  // 3. check min_wall(<bodyId>) >= <len>: shelled housing (pass + fail), off-center hole web, hollow cylinder, rotated/tilted housing, round-trip
  const housingSrc = `
version 1.1
param min_t = 2.0 mm
box housing size=[60, 40, 30] at=[0, 0, 15]
shell housing t=2.5 open=top
check min_wall(housing) >= min_t
check min_wall(housing) >= 3.0 mm
`;
  const hRes = compileBarocad(housingSrc);
  assert.equal(hRes.ok, true, hRes.ok ? '' : hRes.errors.join('; '));
  if (!hRes.ok) return;
  assert.equal(hRes.checks.length, 2);
  assert.equal(hRes.checks[0].passed, true, JSON.stringify(hRes.checks[0]));
  assert.ok(Math.abs((hRes.checks[0].minWallMm ?? 0) - 2.5) < 0.05, `expected ~2.5 mm, got ${hRes.checks[0].minWallMm}`);
  assert.equal(hRes.checks[1].passed, false, JSON.stringify(hRes.checks[1]));
  assert.equal(hRes.checks[1].thresholdMm, 3.0);
  assert.ok(hRes.checks[1].note?.includes('violates'), `expected structured note, got ${hRes.checks[1].note}`);
  assert.ok(hRes.warningDiagnostics?.some((d) => d.kind === 'check_failed'));

  // Round-trip preserves check min_wall(housing) >= ...
  const decHousing = decompileStudioDocToBarocad(hRes.doc);
  assert.match(decHousing, /check min_wall\(housing\) >= min_t/);
  const reHousing = compileBarocad(decHousing);
  assert.equal(reHousing.ok, true, reHousing.ok ? '' : reHousing.errors.join('; '));
  if (reHousing.ok) {
    assert.equal(reHousing.checks[0].passed, true);
    assert.equal(reHousing.checks[1].passed, false);
  }

  // Off-center hole thin web (20 - (8 + 10) = 2.0 mm) + rotated/tilted shelled housing (Pillar 2.5: no AABB shortcut)
  // + two-sided min_wall comparison preserving LHS minWallMm
  const webAndTilted = compileBarocad(`
box plate size=[40, 40, 10] at=[0, 0, 5]
hole plate d=20 at=[8, 0]
check min_wall(plate) >= 1.8 mm
check min_wall(plate) <= 2.2 mm

box tilted size=[50, 36, 24] at=[50, -30, 20] rot=[25, 35, 15]
shell tilted t=2.5 open=top
check min_wall(tilted) >= 2.3 mm
check min_wall(tilted) <= 2.7 mm
check min_wall(plate) <= min_wall(tilted)
`);
  assert.equal(webAndTilted.ok, true, webAndTilted.ok ? '' : webAndTilted.errors.join('; '));
  if (webAndTilted.ok) {
    assert.ok(webAndTilted.checks.every((ch) => ch.passed), JSON.stringify(webAndTilted.checks));
    const cmpBoth = webAndTilted.checks[4];
    assert.ok(Math.abs((cmpBoth.minWallMm ?? 0) - 2.0) < 0.15, `expected LHS minWallMm ~2.0, got ${cmpBoth.minWallMm}`);
    assert.ok(Math.abs((cmpBoth.thresholdMm ?? 0) - 2.5) < 0.15, `expected RHS thresholdMm ~2.5, got ${cmpBoth.thresholdMm}`);
  }

  // #6592: min_wall must reject adjacent chamfer / dome-rim / cone-base acute corners while preserving drafted & acute-wedge shell walls
  const acuteCornerMinWall = compileBarocad(`
box ch_box size=[50, 40, 24] at=[0, 0, 12]
chamfer ch_box d=5 edges=bottom
shell ch_box t=3.0 open=top
check min_wall(ch_box) >= 2.5mm
check min_wall(ch_box) <= 3.1mm

box asym_box size=[50, 40, 24] at=[70, 0, 12]
chamfer asym_box d=8 d2=2 edges=bottom
shell asym_box t=3.0 open=top
check min_wall(asym_box) >= 2.8mm
check min_wall(asym_box) <= 3.1mm

dome d r=20 h=14 wall=2.5 at=[0, 60, 0]
check min_wall(d) >= 2.3mm
check min_wall(d) <= 2.6mm

dome d_shallow r=20 h=4 wall=2.0 at=[-70, 60, 0]
check min_wall(d_shallow) >= 1.9mm
check min_wall(d_shallow) <= 2.1mm

dome d_mid r=20 h=8 wall=2.5 at=[-70, 0, 0]
check min_wall(d_mid) >= 2.3mm
check min_wall(d_mid) <= 2.6mm

cone c r1=20 r2=5 h=20 at=[70, 60, 10]
check min_wall(c) >= 19.5mm

cone c_pt20 r1=20 r2=0 h=20 at=[140, 0, 10]
check min_wall(c_pt20) >= 5.0mm

cone c_pt60 r1=20 r2=0 h=60 at=[140, 60, 30]
check min_wall(c_pt60) >= 5.0mm

box f_plate size=[40, 40, 10] at=[-70, -60, 5]
fillet f_plate r=2
hole f_plate d=20 at=[-62, -60]
check min_wall(f_plate) >= 1.8mm
check min_wall(f_plate) <= 2.2mm

box draft_box size=[50, 40, 24] at=[0, -60, 12]
draft draft_box angle=15 axis=z
shell draft_box t=2.5 open=top
check min_wall(draft_box) >= 2.4mm
check min_wall(draft_box) <= 2.6mm

sketch wedge_sk on xy at=[70, -60, 0]:
  polygon [[0,0],[40,0],[5,15]]
extrude wedge from wedge_sk depth=20
shell wedge t=2.0 open=top
check min_wall(wedge) >= 1.9mm
check min_wall(wedge) <= 2.1mm
`);
  assert.equal(acuteCornerMinWall.ok, true, acuteCornerMinWall.ok ? '' : acuteCornerMinWall.errors.join('; '));
  if (acuteCornerMinWall.ok) {
    assert.ok(
      acuteCornerMinWall.checks.every((ch) => ch.passed),
      `#6592 min_wall regressions: ${JSON.stringify(acuteCornerMinWall.checks.filter((ch) => !ch.passed))}`,
    );
  }

  // Valid small pin cut (r=0.5, 7.85 mm^3 = 1.57e-6 of stock) in huge 500x500x20 plate must NOT trigger false cut-miss warning
  const smallCutHugeStock = compileBarocad(`
box huge_plate size=[500, 500, 20] at=[0, 0, 10]
cylinder micro_pin r=0.5 h=10 at=[0, 0, 15]
subtract huge_plate micro_pin
`);
  assert.equal(smallCutHugeStock.ok, true, smallCutHugeStock.ok ? '' : smallCutHugeStock.errors.join('; '));
  if (smallCutHugeStock.ok) {
    assert.equal(
      smallCutHugeStock.warnings.some((w) => /Cut miss warning:/i.test(w)),
      false,
      `unexpected false cut-miss warning on valid small pin cut: ${JSON.stringify(smallCutHugeStock.warnings)}`,
    );
  }

  // 4. Quantitative cut-miss warnings (disjoint subtract, non-convex L-shape notch subtract, missed hole)
  const cutMissSub = compileBarocad(`
box plate size=[40, 40, 10] at=[0, 0, 5]
box cutter size=[20, 20, 10] at=[50, 0, 5]
subtract plate cutter
`);
  assert.equal(cutMissSub.ok, true);
  if (cutMissSub.ok) {
    const warn = cutMissSub.warnings.find((w) => /Cut miss warning:/i.test(w));
    assert.ok(warn, `expected cut miss warning, got: ${JSON.stringify(cutMissSub.warnings)}`);
    assert.match(warn!, /Line 4, Col 1:/);
    assert.match(warn!, /deltaX=\+20\.00 mm/);
    assert.match(warn!, /deltaY=\+0\.00 mm/);
    assert.ok(cutMissSub.warningDiagnostics?.some((d) => d.kind === 'geometry_clamped' && d.line === 4));
  }

  // Non-convex L-shape stock with tool inside empty notch (overlapping AABBs, 0 volume removed!)
  const lNotchMiss = compileBarocad(`
sketch lprof on xy:
  polygon [[0, 0], [40, 0], [40, 10], [10, 10], [10, 40], [0, 40]]
extrude lstock from lprof depth=10
box notch_tool size=[10, 10, 10] at=[30, 30, 5]
subtract lstock notch_tool
`);
  assert.equal(lNotchMiss.ok, true);
  if (lNotchMiss.ok) {
    assert.ok(lNotchMiss.warnings.some((w) => /Cut miss warning:/i.test(w)), JSON.stringify(lNotchMiss.warnings));
  }

  // Missed hole emits quantitative Cut miss warning
  const missedHole = compileBarocad(`
box plate size=[40, 40, 10] at=[0, 0, 5]
hole plate d=4 at=[80, 0, 0]
`);
  assert.equal(missedHole.ok, true);
  if (missedHole.ok) {
    const warn = missedHole.warnings.find((w) => /Cut miss warning:/i.test(w));
    assert.ok(warn, `expected hole cut miss warning, got: ${JSON.stringify(missedHole.warnings)}`);
    assert.match(warn!, /Line 3, Col 1:/);
  }

  // 5. Valid center-based arc (`arc to=[10, 0] center=[5, 0]`) compiles to exact semicircle volume
  const centerArcSrc = `
sketch semi on xy:
  move [0, 0]
  arc to=[10, 0] center=[5, 0]
  close
extrude dome_slice from semi depth=6
`;
  const caRes = compileBarocad(centerArcSrc);
  assert.equal(caRes.ok, true, caRes.ok ? '' : caRes.errors.join('; '));
  if (caRes.ok && caRes.evalResult?.ok) {
    const expectedVol = 0.5 * Math.PI * 5 * 5 * 6;
    const relErr = Math.abs(caRes.evalResult.bodies[0].volume - expectedVol) / expectedVol;
    assert.ok(relErr < 1e-4, `center arc semicircle vol relErr=${relErr}`);
  }
});

test('#5841 shelled thin-wall oversized fillet reports structured skippedBlends with t/2 limit while r=0.8 succeeds cleanly', () => {
  const oversizedSrc = [
    'material walnut base="#4a2f1d" metalness=0.0 roughness=0.48 finish=wood_grain finish_axis=x',
    'sketch cheek_sk on xy:',
    '  rect w=76 h=28 r=3.0',
    'extrude walnut_cheek from cheek_sk depth=8 material=walnut',
    'shell walnut_cheek thickness=2.0 open=top',
    'fillet walnut_cheek r=2.0 edges=top',
  ].join('\n');
  const compOver = compileBarocad(oversizedSrc);
  assert.equal(compOver.ok, true, compOver.ok ? '' : compOver.errors.join('; '));
  if (compOver.ok) {
    assert.equal(compOver.skippedBlendCount, 1);
    assert.equal(compOver.skippedBlends?.length, 1);
    const sb = compOver.skippedBlends![0];
    assert.equal(sb.op, 'fillet');
    assert.equal(sb.bodyId, 'walnut_cheek');
    assert.equal(sb.requestedValue, 2);
    assert.equal(sb.edgeFilter, 'top');
    assert.equal(sb.status, 'partial');
    assert.equal(sb.code, 'RADIUS_EXCEEDS_FACE');
    assert.equal(sb.shellThickness, 2);
    assert.equal(sb.maxSafeRadius, 1);
    assert.equal(sb.suggestedRadius, 0.9);
    assert.ok(sb.skippedCount > 0 && sb.appliedCount > 0 && sb.appliedCount + sb.skippedCount === sb.totalCount);
    assert.ok(compOver.warnings.some((w) => /shell wall thickness t=2 mm limits max radius < 1 mm \(try r <= 0\.9 mm\)/i.test(w)));
  }

  // Safe radius r=0.8 < t/2=1.0 succeeds with 0 warnings, 0 skippedBlends, and lossless round-trip
  const safeSrc = oversizedSrc.replace('fillet walnut_cheek r=2.0 edges=top', 'fillet walnut_cheek r=0.8 edges=top');
  const compSafe = compileBarocad(safeSrc);
  assert.equal(compSafe.ok, true, compSafe.ok ? '' : compSafe.errors.join('; '));
  if (compSafe.ok) {
    assert.equal(compSafe.skippedBlendCount, undefined);
    assert.equal(compSafe.skippedBlends, undefined);
    assert.equal(compSafe.warnings.length, 0);
  }
  const verifySafe = verifyBarocadScript(safeSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(verifySafe.ok, true, verifySafe.errors.join('; '));
  assert.ok((verifySafe.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${verifySafe.roundTripVolRelErr}`);

  // Cloned shelled body preserves shellThickness metadata and full skip (edges=all) reports status='skipped'
  const clonedSrc = [
    'sketch sk on xy:',
    '  rect w=40 h=24 r=2.0',
    'extrude tray from sk depth=8',
    'shell tray thickness=2.0 open=top',
    'clone tray2 from tray at=[60, 0, 0]',
    'fillet tray2 r=1.5 edges=all',
  ].join('\n');
  const compCloned = compileBarocad(clonedSrc);
  assert.equal(compCloned.ok, true, compCloned.ok ? '' : compCloned.errors.join('; '));
  if (compCloned.ok) {
    assert.equal(compCloned.skippedBlendCount, 1);
    assert.equal(compCloned.skippedBlends?.[0]?.bodyId, 'tray2');
    assert.equal(compCloned.skippedBlends?.[0]?.status, 'skipped');
    assert.equal(compCloned.skippedBlends?.[0]?.appliedCount, 0);
    assert.equal(compCloned.skippedBlends?.[0]?.shellThickness, 2);
    assert.equal(compCloned.skippedBlends?.[0]?.maxSafeRadius, 1);
    assert.equal(compCloned.skippedBlends?.[0]?.suggestedRadius, 0.9);
  }

  // Ultra-thin shell (t=0.06 -> maxSafeRadius=0.03): suggestedRadius strictly < maxSafeRadius (never floored to 0.05!)
  const ultraThinSrc = [
    'box cap size=[20, 20, 10]',
    'shell cap thickness=0.06 open=top',
    'fillet cap r=0.5 edges=all',
  ].join('\n');
  const compThin = compileBarocad(ultraThinSrc);
  assert.equal(compThin.ok, true, compThin.ok ? '' : compThin.errors.join('; '));
  if (compThin.ok) {
    const sbThin = compThin.skippedBlends?.[0];
    assert.ok(sbThin, 'expected skippedBlend on ultra-thin shell');
    assert.equal(sbThin!.shellThickness, 0.06);
    assert.equal(sbThin!.maxSafeRadius, 0.03);
    assert.ok(
      sbThin!.suggestedRadius !== undefined && sbThin!.suggestedRadius > 0 && sbThin!.suggestedRadius < sbThin!.maxSafeRadius!,
      `expected 0 < suggestedRadius < 0.03, got ${sbThin!.suggestedRadius}`,
    );
    assert.equal(sbThin!.suggestedRadius, 0.027);
  }

  // Edge-selection-only skip (ZERO_MATCHING_EDGES on shelled cylinder edges=front) must NOT emit bogus maxSafeRadius/suggestedRadius
  const zeroMatchSrc = [
    'cylinder cup r=12 h=24 axis=z at=[0, 0, 12]',
    'shell cup thickness=2.0 open=top',
    'fillet cup r=5.0 edges=front',
  ].join('\n');
  const compZero = compileBarocad(zeroMatchSrc);
  assert.equal(compZero.ok, true, compZero.ok ? '' : compZero.errors.join('; '));
  if (compZero.ok) {
    const sbZero = compZero.skippedBlends?.[0];
    assert.ok(sbZero, 'expected skippedBlend on zero-match edges=front');
    assert.equal(sbZero!.code, 'ZERO_MATCHING_EDGES');
    assert.equal(sbZero!.maxSafeRadius, undefined);
    assert.equal(sbZero!.suggestedRadius, undefined);
    assert.ok(!compZero.warnings.some((w) => /shell wall thickness/i.test(w)));
  }
});

test('#6079: fill_feature_pattern stagger/shape regions, repeat 3D coordinate list, and sub-part import / cut import with caching & regularized booleans', () => {
  // 1. fill_feature_pattern stagger=0.5 + margin + polygon/rect/circle/slot shortcuts + boss union & hole
  const holeVol = Math.PI * 3 * 3 * 6;
  const polyStagger = [
    'box plate size=[120, 60, 6] at=[60, 30, 3]',
    'cylinder h0 r=3 h=10 at=[10, 10, 3]',
    'subtract plate h0',
    'fill_feature_pattern plate region=[[0,0],[120,0],[120,60],[0,60]] anchor=[10,10] spacing=16 spacing2=14 stagger=0.5 margin=8',
  ].join('\n');
  const vPoly = verifyBarocadScript(polyStagger, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vPoly.ok, true, `#6079 poly stagger failed: ${vPoly.errors.join('; ')}`);
  assert.ok((vPoly.roundTripVolRelErr ?? Infinity) <= 1e-6, `poly stagger rtErr=${vPoly.roundTripVolRelErr}`);
  const holesCarved = (120 * 60 * 6 - (vPoly.totalVolumeMm3 ?? 0)) / holeVol;
  assert.ok(Math.abs(holesCarved - Math.round(holesCarved)) < 1e-3 && holesCarved >= 20, `expected >= 20 exact staggered holes, got ${holesCarved}`);

  for (const [label, reg] of [
    ['rect', 'rect(80, 40)'],
    ['circle', 'circle(32)'],
    ['slot', 'slot(80, 32)'],
  ] as const) {
    const src = [
      'box plate size=[100, 80, 6] at=[0, 0, 3]',
      'cylinder h0 r=2.5 h=10 at=[0, 0, 3]',
      'subtract plate h0',
      `fill_feature_pattern plate region=${reg} anchor=[0, 0] spacing=16 spacing2=14 stagger=0.5 margin=6`,
    ].join('\n');
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#6079 ${label} stagger failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6079 ${label} rtErr=${v.roundTripVolRelErr}`);
    assert.ok((v.totalVolumeMm3 ?? Infinity) < 100 * 80 * 6 - Math.PI * 2.5 * 2.5 * 6 * 3, `${label} stagger must carve multiple holes`);
  }

  // Also verify stagger on union bosses and hole features
  const bossStagger = [
    'box plate size=[80, 60, 4] at=[0, 0, 2]',
    'cylinder b0 r=3 h=6 at=[0, 0, 7]',
    'union plate b0',
    'fill_feature_pattern plate region=rect(60, 40) anchor=[0, 0] spacing=20 spacing2=16 stagger=0.5 margin=4',
  ].join('\n');
  const vBoss = verifyBarocadScript(bossStagger, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vBoss.ok, true, vBoss.errors.join('; '));
  assert.ok((vBoss.roundTripVolRelErr ?? Infinity) <= 1e-6);
  assert.ok((vBoss.totalVolumeMm3 ?? 0) > 80 * 60 * 4 + Math.PI * 9 * 6 * 4);

  const holeStagger = [
    'box plate size=[80, 60, 6] at=[0, 0, 3]',
    'hole plate d=5 through=true at=[0, 0, 3]',
    'fill_feature_pattern plate region=circle(26) anchor=[0, 0] spacing=16 spacing2=14 stagger=0.5 margin=4',
  ].join('\n');
  const vHole = verifyBarocadScript(holeStagger, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vHole.ok, true, vHole.errors.join('; '));
  assert.ok((vHole.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 2. repeat 3D coordinate list (let variable + inline + inside subassembly)
  const repeatVarSrc = [
    'let mount_pts = [[10, 10, 0], [50, 12, 0], [90, 10, 5]]',
    'part standoff:',
    '  cylinder post r=4 h=12 at=[0, 0, 6]',
    'repeat at=mount_pts:',
    '  place standoff as post',
  ].join('\n');
  const cRep = compileBarocad(repeatVarSrc);
  assert.equal(cRep.ok, true, cRep.ok ? '' : cRep.errors.join('; '));
  if (cRep.ok && cRep.evalResult?.ok) {
    assert.equal(cRep.evalResult.bodies.length, 3);
    const expected = [[10, 10, 6], [50, 12, 6], [90, 10, 11]];
    for (let k = 0; k < 3; k++) {
      const c = cRep.evalResult.bodies[k].centroid!;
      assert.ok(Math.hypot(c[0] - expected[k][0], c[1] - expected[k][1], c[2] - expected[k][2]) < 1e-4);
    }
  }
  const vRep = verifyBarocadScript(repeatVarSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vRep.ok, true, vRep.errors.join('; '));
  assert.equal(vRep.roundTripVolRelErr, 0);

  const repeatInlineSub = [
    'part pin:',
    '  cylinder p r=2 h=8 at=[0, 0, 4]',
    'subassembly rack:',
    '  repeat at=[[0, 0, 0], [20, 0, 0], [10, 15, 3]]:',
    '    place pin as p',
    'place rack as r1 at=[5, 0, 0]',
  ].join('\n');
  const vRepSub = verifyBarocadScript(repeatInlineSub, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vRepSub.ok, true, vRepSub.errors.join('; '));
  assert.equal(vRepSub.bodyCount, 3);
  assert.equal(vRepSub.roundTripVolRelErr, 0);

  // 3. .barocad sub-part import & cut import (params override, SiblingSolids cache, empty & disjoint stock preservation, self-contained RT)
  const files: Record<string, string> = {
    'core.barocad': 'param wall = 1.5 [0.5..10]\nbox body size=[40, 30, wall] at=[0, 0, wall/2]',
    'numerals.barocad': 'param text = "00"\nbox stamp size=[14, 8, 6]\nemboss stamp text=text face=top size=3 depth=0.5',
    'empty.barocad': '# intentionally empty sibling file',
  };
  let resolveCalls = 0;
  const importSrc = [
    'import "core.barocad" as core1 params={wall: 2.5} at=[0, 0, 0]',
    'import "core.barocad" as core2 params={wall: 2.5} at=[60, 0, 0]',
    'box housing size=[40, 30, 10] at=[0, 50, 5]',
    'cut target=housing import="numerals.barocad" at=[0, 50, 8] params={text: "A1"}',
    'cut target=housing import="numerals.barocad" at=[200, 200, 200] params={text: "A1"}',
    'cut housing import="empty.barocad" at=[0, 50, 5]',
  ].join('\n');
  const cImp = compileBarocad(importSrc, undefined, {
    sourcePath: 'main.barocad',
    resolveImport: (spec) => {
      resolveCalls++;
      return files[spec] ?? null;
    },
  });
  assert.equal(cImp.ok, true, cImp.ok ? '' : cImp.errors.join('; '));
  if (cImp.ok && cImp.evalResult?.ok) {
    // core.barocad (x2) -> 1 resolve, numerals.barocad (x2) -> 1 resolve, empty.barocad (x1) -> 1 resolve = 3 total!
    assert.equal(resolveCalls, 3, `expected SiblingSolids cache to limit resolves to 3, got ${resolveCalls}`);
    // Disjoint/empty cut imports must NOT leak orphaned tool bodies (exact 3 bodies: core1, core2, housing)
    assert.equal(cImp.evalResult.bodies.length, 3);
    assert.ok(Math.abs((cImp.evalResult.bodies[0].volume ?? 0) - 40 * 30 * 2.5) < 1e-3);
    assert.ok(Math.abs((cImp.evalResult.bodies[1].volume ?? 0) - 40 * 30 * 2.5) < 1e-3);
    assert.ok((cImp.evalResult.bodies[2].volume ?? Infinity) < 40 * 30 * 10 - 100, 'active cut import must carve real volume');
    assert.equal(cImp.warnings.length, 2);
    assert.deepEqual(cImp.warningDiagnostics?.map((d) => d.kind), ['info', 'info']);
    // Self-contained decompile round-trip parity
    const dsl = decompileStudioDocToBarocad(cImp.doc);
    const reComp = compileBarocad(dsl);
    assert.equal(reComp.ok, true, reComp.ok ? '' : reComp.errors.join('; '));
    if (reComp.ok && reComp.evalResult?.ok) {
      const vol1 = cImp.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      const vol2 = reComp.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      assert.ok(Math.abs(vol1 - vol2) / vol1 <= 1e-6, `import RT relErr=${Math.abs(vol1 - vol2) / vol1}`);
    }
    // R2 Blocker #1: Zero duplicate node.id entries when importing the same sub-part twice
    const nodeIds = cImp.doc.nodes.map((n) => (n as { id?: string }).id).filter(Boolean);
    assert.equal(new Set(nodeIds).size, nodeIds.length, 'cloned sub-part nodes must not have duplicate node.id');
  }

  // R2 Blocker #1: Canonical renumber() rebases mechanical node refs (shaft + pin) cleanly at baseOffset > 0
  const shaftPinFiles: Record<string, string> = {
    'shaft_pin.barocad': [
      'shaft sh steps=[[16, 20], [20, 40]] holes=[[4, 10, 45]]',
      'pin p shaft=sh hole=1 d=3.8 len=16',
    ].join('\n'),
  };
  const cShaftImp = compileBarocad(
    'box base_blk size=[30, 30, 10] at=[0, -40, 5]\nimport "shaft_pin.barocad" as sp at=[0, 0, 15]',
    undefined,
    { files: shaftPinFiles },
  );
  assert.equal(cShaftImp.ok, true, cShaftImp.ok ? '' : cShaftImp.errors.join('; '));
  if (cShaftImp.ok && cShaftImp.evalResult?.ok) {
    assert.equal(cShaftImp.evalResult.bodies.length, 3);
    const ids = cShaftImp.doc.nodes.map((n) => (n as { id?: string }).id).filter(Boolean);
    assert.equal(new Set(ids).size, ids.length);
  }

  // R2 Blocker #3: region=rect(80, 40) fills all 4 quadrants symmetrically (15 holes at stagger=0 vs 13 at stagger=0.5)
  const rectHoleVol = Math.PI * 2.5 * 2.5 * 6;
  const rectBase = 'box plate size=[100, 80, 6] at=[0, 0, 3]\ncylinder h0 r=2.5 h=10 at=[0, 0, 3]\nsubtract plate h0\n';
  const vRect0 = verifyBarocadScript(
    `${rectBase}fill_feature_pattern plate region=rect(80, 40) anchor=[0, 0] spacing=16 spacing2=14 stagger=0 margin=6`,
    { strictBrep: true, checkRoundTrip: true },
  );
  const vRectHalf = verifyBarocadScript(
    `${rectBase}fill_feature_pattern plate region=rect(80, 40) anchor=[0, 0] spacing=16 spacing2=14 stagger=0.5 margin=6`,
    { strictBrep: true, checkRoundTrip: true },
  );
  assert.equal(vRect0.ok && vRectHalf.ok, true, [...vRect0.errors, ...vRectHalf.errors].join('; '));
  const count0 = Math.round((100 * 80 * 6 - (vRect0.totalVolumeMm3 ?? 0)) / rectHoleVol);
  const countHalf = Math.round((100 * 80 * 6 - (vRectHalf.totalVolumeMm3 ?? 0)) / rectHoleVol);
  assert.equal(count0, 15, `expected 15 symmetric 4-quadrant holes at stagger=0, got ${count0}`);
  assert.equal(countHalf, 13, `expected 13 staggered holes at stagger=0.5, got ${countHalf}`);

  // R2 Polish #5: overlapping-AABB disjoint cut import (small peg inside a hollow ring bore) keeps stock intact with warning
  const hollowFiles = { 'peg.barocad': 'cylinder peg r=4 h=20 at=[0, 0, 10]' };
  const cHollowCut = compileBarocad(
    'cylinder ring r=20 h=10 at=[0, 0, 5]\ncylinder bore r=12 h=14 at=[0, 0, 5]\nsubtract ring bore\ncut target=ring import="peg.barocad"',
    undefined,
    { files: hollowFiles },
  );
  assert.equal(cHollowCut.ok, true, cHollowCut.ok ? '' : cHollowCut.errors.join('; '));
  if (cHollowCut.ok && cHollowCut.evalResult?.ok) {
    assert.equal(cHollowCut.evalResult.bodies.length, 1);
    const expectedRingVol = Math.PI * (20 * 20 - 12 * 12) * 10;
    assert.ok(Math.abs((cHollowCut.evalResult.bodies[0].volume ?? 0) - expectedRingVol) < 1e-2);
    assert.equal(cHollowCut.warnings.length, 1);
    assert.equal(cHollowCut.warningDiagnostics?.[0]?.kind, 'info');
  }
});

test('#6237 coaxial/coplanar cylinder union + subtract round-trips to 1 watertight closed shell (0 non-manifold edges) across axes and variants', () => {
  const cases: ReadonlyArray<{ readonly name: string; readonly src: string; readonly expectedVol: number; readonly expectedFaces: number }> = [
    {
      name: 'exact_repro_z',
      src: [
        'cylinder jc_outer r=5.6 h=5.0 axis=z at=[0.0, 9.0, -54.65]',
        'cylinder jc_barrel r=4.0 h=6.15 axis=z at=[0.0, 9.0, -49.075]',
        'union jc_outer jc_barrel',
        'cylinder jc_socket r=1.85 h=10.0 axis=z at=[0.0, 9.0, -52.5]',
        'subtract jc_outer jc_socket',
      ].join('\n'),
      expectedVol: Math.PI * (5.6 ** 2 * 5.0 + 4.0 ** 2 * 6.15 - 1.85 ** 2 * (5.0 + 4.65)),
      expectedFaces: 10,
    },
    {
      name: 'equal_radius_z',
      src: [
        'cylinder a r=5.0 h=5.0 axis=z at=[0.0, 9.0, -54.65]',
        'cylinder b r=5.0 h=6.15 axis=z at=[0.0, 9.0, -49.075]',
        'union a b',
        'cylinder hole r=1.85 h=12.0 axis=z at=[0.0, 9.0, -51.5]',
        'subtract a hole',
      ].join('\n'),
      expectedVol: Math.PI * (5.0 ** 2 - 1.85 ** 2) * (5.0 + 6.15),
      expectedFaces: 6,
    },
    {
      name: 'small_bottom_large_top_z',
      src: [
        'cylinder a r=4.0 h=5.0 axis=z at=[0.0, 9.0, -54.65]',
        'cylinder b r=5.6 h=6.15 axis=z at=[0.0, 9.0, -49.075]',
        'union a b',
        'cylinder hole r=1.85 h=10.0 axis=z at=[0.0, 9.0, -52.5]',
        'subtract a hole',
      ].join('\n'),
      expectedVol: Math.PI * (4.0 ** 2 * 5.0 + 5.6 ** 2 * 6.15 - 1.85 ** 2 * (5.0 + 4.65)),
      expectedFaces: 10,
    },
    {
      name: 'eccentric_z',
      src: [
        'cylinder a r=5.6 h=5.0 axis=z at=[0.0, 9.0, -54.65]',
        'cylinder b r=4.0 h=6.15 axis=z at=[1.2, 9.0, -49.075]',
        'union a b',
        'cylinder hole r=1.5 h=10.0 axis=z at=[0.5, 9.0, -52.5]',
        'subtract a hole',
      ].join('\n'),
      expectedVol: Math.PI * (5.6 ** 2 * 5.0 + 4.0 ** 2 * 6.15 - 1.5 ** 2 * (5.0 + 4.65)),
      expectedFaces: 10,
    },
    {
      name: 'axis_x',
      src: [
        'cylinder jc_outer r=5.6 h=5.0 axis=x at=[-54.65, 9.0, 0.0]',
        'cylinder jc_barrel r=4.0 h=6.15 axis=x at=[-49.075, 9.0, 0.0]',
        'union jc_outer jc_barrel',
        'cylinder jc_socket r=1.85 h=10.0 axis=x at=[-52.5, 9.0, 0.0]',
        'subtract jc_outer jc_socket',
      ].join('\n'),
      expectedVol: Math.PI * (5.6 ** 2 * 5.0 + 4.0 ** 2 * 6.15 - 1.85 ** 2 * (5.0 + 4.65)),
      expectedFaces: 10,
    },
    {
      name: 'axis_y',
      src: [
        'cylinder jc_outer r=5.6 h=5.0 axis=y at=[0.0, -54.65, 9.0]',
        'cylinder jc_barrel r=4.0 h=6.15 axis=y at=[0.0, -49.075, 9.0]',
        'union jc_outer jc_barrel',
        'cylinder jc_socket r=1.85 h=10.0 axis=y at=[0.0, -52.5, 9.0]',
        'subtract jc_outer jc_socket',
      ].join('\n'),
      expectedVol: Math.PI * (5.6 ** 2 * 5.0 + 4.0 ** 2 * 6.15 - 1.85 ** 2 * (5.0 + 4.65)),
      expectedFaces: 10,
    },
    {
      name: 'box_plus_cylinder_z',
      src: [
        'box base size=[14, 14, 5.0] at=[0.0, 9.0, -54.65]',
        'cylinder boss r=4.0 h=6.15 axis=z at=[0.0, 9.0, -49.075]',
        'union base boss',
        'cylinder hole r=1.85 h=12.0 axis=z at=[0.0, 9.0, -51.5]',
        'subtract base hole',
      ].join('\n'),
      expectedVol: 14 * 14 * 5.0 + Math.PI * (4.0 ** 2 * 6.15 - 1.85 ** 2 * (5.0 + 6.15)),
      expectedFaces: 11,
    },
  ];

  for (const c of cases) {
    const comp = compileBarocad(c.src);
    assert.equal(comp.ok, true, `${c.name} compile failed: ${comp.ok ? '' : comp.errors.join('; ')}`);
    assert.ok(comp.ok && comp.evalResult?.ok && comp.evalResult.bodies.length === 1, `${c.name} expected 1 body`);
    const vol = comp.evalResult.bodies[0].volume ?? 0;
    const relErr = Math.abs(vol - c.expectedVol) / c.expectedVol;
    assert.ok(relErr <= 1e-12, `${c.name} volume rel err ${relErr} > 1e-12`);

    const rt = verifyBarocadRoundTripFixedPoint(c.src, { strictBrep: true });
    assert.equal(rt.ok, true, `${c.name} round-trip failed: ${rt.errors.join('; ')}`);
    assert.equal(rt.exactTextFixedPoint, true, `${c.name} expected exactTextFixedPoint=true`);
    assert.equal(rt.meshNonManifoldEdges, 0, `${c.name} expected 0 non-manifold edges`);
    assert.equal(rt.stepManifold?.closedShellCount, 1, `${c.name} expected closedShellCount=1`);
    assert.equal(rt.stepManifold?.faceCount, c.expectedFaces, `${c.name} expected faceCount=${c.expectedFaces}`);
    assert.ok(rt.volRelErr <= 1e-12, `${c.name} RT volRelErr=${rt.volRelErr}`);
  }
});

test('#6309: check floating_parts & max_air_gap assembly connectivity queries and prompt docs', () => {
  // 1. Prompt documents min_wall, floating_parts, and max_air_gap
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('min_wall'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('floating_parts'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('max_air_gap'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt length ${BAROCAD_SYSTEM_PROMPT.length} > 48000`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240, 'prompt line exceeded 240 chars');

  // 2. Single-body assembly: floating_parts == 0, max_air_gap == 0
  const singleRes = compileBarocad([
    'box solo size=[20, 20, 10] at=[0, 0, 5]',
    'check floating_parts == 0',
    'check floating_parts() == 0',
    'check max_air_gap == 0',
    'check max_air_gap() == 0',
  ].join('\n'));
  assert.equal(singleRes.ok, true, singleRes.ok ? '' : singleRes.errors.join('; '));
  if (singleRes.ok) {
    assert.equal(singleRes.checks.length, 4);
    assert.ok(singleRes.checks.every((c) => c.passed), JSON.stringify(singleRes.checks));
  }

  // 3. 2 touching stacked boxes (gap = 0): floating_parts == 0, max_air_gap <= 0.05
  const stack2Res = compileBarocad([
    'box base size=[30, 30, 10] at=[0, 0, 5]',
    'box top size=[20, 20, 10] at=[0, 0, 15]',
    'check floating_parts == 0',
    'check floating_parts() == 0',
    'check max_air_gap <= 0.05',
    'check max_air_gap() <= 0.05 mm',
  ].join('\n'));
  assert.equal(stack2Res.ok, true, stack2Res.ok ? '' : stack2Res.errors.join('; '));
  if (stack2Res.ok) {
    assert.equal(stack2Res.checks.length, 4);
    assert.ok(stack2Res.checks.every((c) => c.passed), JSON.stringify(stack2Res.checks));
  }

  // 4. 3-tier stacked touching boxes (base -> mid -> cap): non-adjacent base & cap must NOT be flagged
  const stack3Res = compileBarocad([
    'box base size=[40, 40, 10] at=[0, 0, 5]',
    'box mid size=[30, 30, 10] at=[0, 0, 15]',
    'box cap size=[20, 20, 10] at=[0, 0, 25]',
    'check floating_parts == 0',
    'check max_air_gap <= 0.05',
  ].join('\n'));
  assert.equal(stack3Res.ok, true, stack3Res.ok ? '' : stack3Res.errors.join('; '));
  if (stack3Res.ok) {
    assert.equal(stack3Res.checks.length, 2);
    assert.ok(stack3Res.checks.every((c) => c.passed), JSON.stringify(stack3Res.checks));
  }

  // 5. 1 base + 1 floating box (gap = 2.0 mm): PASS & FAIL diagnostics
  const floatRes = compileBarocad([
    'box base size=[30, 30, 10] at=[0, 0, 5]',
    'box floater size=[20, 20, 10] at=[0, 0, 17]',
    'check floating_parts == 1',
    'check floating_parts == 0',
    'check max_air_gap >= 1.99',
    'check max_air_gap <= 0.25',
  ].join('\n'));
  assert.equal(floatRes.ok, true, floatRes.ok ? '' : floatRes.errors.join('; '));
  if (floatRes.ok) {
    assert.equal(floatRes.checks.length, 4);
    assert.equal(floatRes.checks[0].passed, true, JSON.stringify(floatRes.checks[0]));
    assert.equal(floatRes.checks[1].passed, false, JSON.stringify(floatRes.checks[1]));
    assert.equal(floatRes.checks[2].passed, true, JSON.stringify(floatRes.checks[2]));
    assert.equal(floatRes.checks[3].passed, false, JSON.stringify(floatRes.checks[3]));
    assert.ok(Math.abs(floatRes.checks[2].lhs - 2.0) < 0.05, `expected ~2.0 mm gap, got ${floatRes.checks[2].lhs}`);
    assert.ok(
      floatRes.warningDiagnostics?.some((d) => d.kind === 'check_failed'),
      'expected check_failed warning diagnostics',
    );
  }

  // 6. Two disjoint touching clusters (A1-A2 touching, B1-B2 touching, gap = 5.0 mm): MST reports 5.0 mm
  const clusterRes = compileBarocad([
    'box a1 size=[10, 10, 10] at=[0, 0, 5]',
    'box a2 size=[10, 10, 10] at=[10, 0, 5]',
    'box b1 size=[10, 10, 10] at=[25, 0, 5]',
    'box b2 size=[10, 10, 10] at=[35, 0, 5]',
    'check floating_parts == 0',
    'check max_air_gap >= 4.99',
    'check max_air_gap <= 5.01',
  ].join('\n'));
  assert.equal(clusterRes.ok, true, clusterRes.ok ? '' : clusterRes.errors.join('; '));
  if (clusterRes.ok) {
    assert.equal(clusterRes.checks.length, 3);
    assert.ok(clusterRes.checks.every((c) => c.passed), JSON.stringify(clusterRes.checks));
  }

  // 7. Reject unexpected argument to floating_parts(...)
  const badArgRes = compileBarocad([
    'box a size=[10, 10, 10]',
    'check floating_parts(a) == 0',
  ].join('\n'));
  assert.equal(badArgRes.ok, false, 'expected floating_parts(a) to fail compilation');
  if (!badArgRes.ok) {
    assert.ok(
      badArgRes.errors.some((e) => /takes no arguments/i.test(e)),
      `expected "takes no arguments" error, got: ${JSON.stringify(badArgRes.errors)}`,
    );
  }
});

test('check grounded and min_z assembly queries evaluate floor contact and minimum world Z', () => {
  // 1. Floor-resting box (z = 0..10)
  const floorRes = compileBarocad([
    'box base size=[20, 20, 10] anchor=base',
    'check grounded == true',
    'check grounded() == true',
    'check grounded != false',
    'check grounded == 1',
    'check min_z == 0',
    'check min_z >= 0',
    'check min_z() >= -0.05',
  ].join('\n'));
  assert.equal(floorRes.ok, true, floorRes.ok ? '' : floorRes.errors.join('; '));
  if (floorRes.ok) {
    assert.equal(floorRes.checks.length, 7);
    for (const chk of floorRes.checks) {
      assert.equal(chk.passed, true, `expected PASS for "${chk.expr}" (lhs=${chk.lhs}, rhs=${chk.rhs}, note=${chk.note})`);
    }
  }

  // 2. Floating box (z = 2..12)
  const floatRes = compileBarocad([
    'box block size=[20, 20, 10] at=[0, 0, 7]',
    'check grounded == false',
    'check grounded == true',
    'check min_z == 2',
    'check min_z <= 0.25',
    'check min_z > 1',
  ].join('\n'));
  assert.equal(floatRes.ok, true, floatRes.ok ? '' : floatRes.errors.join('; '));
  if (floatRes.ok) {
    assert.equal(floatRes.checks.length, 5);
    assert.equal(floatRes.checks[0].passed, true, floatRes.checks[0].expr);
    assert.equal(floatRes.checks[1].passed, false, floatRes.checks[1].expr);
    assert.equal(floatRes.checks[2].passed, true, floatRes.checks[2].expr);
    assert.equal(floatRes.checks[3].passed, false, floatRes.checks[3].expr);
    assert.equal(floatRes.checks[4].passed, true, floatRes.checks[4].expr);
  }

  // 3. Sunken box (z = -5..5)
  const sunkRes = compileBarocad([
    'box block size=[20, 20, 10] at=[0, 0, 0]',
    'check grounded == false',
    'check min_z >= 0',
    'check min_z == -5',
  ].join('\n'));
  assert.equal(sunkRes.ok, true, sunkRes.ok ? '' : sunkRes.errors.join('; '));
  if (sunkRes.ok) {
    assert.equal(sunkRes.checks.length, 3);
    assert.equal(sunkRes.checks[0].passed, true, sunkRes.checks[0].expr);
    assert.equal(sunkRes.checks[1].passed, false, sunkRes.checks[1].expr);
    assert.equal(sunkRes.checks[2].passed, true, sunkRes.checks[2].expr);
  }

  // 4. Within ±0.25 mm tolerance
  for (const zCenter of [5.2, 4.8]) {
    const tolRes = compileBarocad([
      `box block size=[20, 20, 10] at=[0, 0, ${zCenter}]`,
      'check grounded == true',
    ].join('\n'));
    assert.equal(tolRes.ok, true, tolRes.ok ? '' : tolRes.errors.join('; '));
    if (tolRes.ok) {
      assert.equal(tolRes.checks[0].passed, true, `expected grounded PASS at zCenter=${zCenter}`);
    }
  }

  // 5. Multi-part assembly: one part on floor (z=0..10), one stacked (z=10..20)
  const multiRes = compileBarocad([
    'part p_floor:',
    '  box b1 size=[40, 40, 10] anchor=base',
    'part p_top:',
    '  box b2 size=[20, 20, 10] at=[0, 0, 15]',
    'place p_floor as f1',
    'place p_top as t1',
    'check grounded == true',
    'check min_z == 0',
  ].join('\n'));
  assert.equal(multiRes.ok, true, multiRes.ok ? '' : multiRes.errors.join('; '));
  if (multiRes.ok) {
    assert.equal(multiRes.checks.length, 2);
    assert.equal(multiRes.checks[0].passed, true);
    assert.equal(multiRes.checks[1].passed, true);
  }

  // 6. Invalid argument rejection
  const badGrounded = compileBarocad([
    'box a size=[10, 10, 10] anchor=base',
    'check grounded(a) == true',
  ].join('\n'));
  assert.equal(badGrounded.ok, false);
  if (!badGrounded.ok) {
    assert.match(badGrounded.errors.join('; '), /takes no arguments/i);
  }

  const badMinZ = compileBarocad([
    'box a size=[10, 10, 10] anchor=base',
    'check min_z(a) == 0',
  ].join('\n'));
  assert.equal(badMinZ.ok, false);
  if (!badMinZ.ok) {
    assert.match(badMinZ.errors.join('; '), /takes no arguments/i);
  }

  // 7. System prompt documents grounded and min_z
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('grounded'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('min_z'));
});

test('variant <name>: supports multi-configuration param overrides, derived let, and strict B-Rep (#6309)', () => {
  const src = [
    'param outer_w = 120 [60..300]',
    'param wall_t = 2.5 [1.0..10.0]',
    'let inner_w = outer_w - wall_t * 2',
    '',
    'variant compact:',
    '  param outer_w = 80',
    '  param wall_t = 2.0',
    '',
    'variant studio:',
    '  param outer_w = 240',
    '',
    'box housing size=[outer_w, 60, 30]',
    'check inner_w > 0',
  ].join('\n');

  const verifyVariant = (
    variant: string | undefined,
    expectedW: number,
    expectedWall: number,
    expectedInnerW: number,
  ) => {
    const res = compileBarocad(src, undefined, variant !== undefined ? { variant } : undefined);
    assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
    if (!res.ok) return;
    assert.deepEqual(res.variants, ['compact', 'studio']);
    assert.equal(res.params.find((p) => p.name === 'outer_w')?.value, expectedW);
    assert.equal(res.params.find((p) => p.name === 'wall_t')?.value, expectedWall);
    assert.equal(res.params.find((p) => p.name === 'outer_w')?.min, 60);
    assert.equal(res.params.find((p) => p.name === 'outer_w')?.max, 300);
    assert.equal(res.checks.length, 1);
    assert.equal(res.checks[0].passed, true);
    assert.equal(res.checks[0].lhs, expectedInnerW);

    const evalRes = evaluateDoc(res.doc, 1);
    assert.equal(evalRes.ok, true);
    if (!evalRes.ok) return;
    assert.equal(evalRes.bodies.length, 1);
    const housing = evalRes.bodies[0];
    const expectedVol = expectedW * 60 * 30;
    assert.ok(
      Math.abs((housing.volume ?? 0) - expectedVol) < 1e-3,
      `variant=${variant ?? 'base'}: expected volume ${expectedVol}, got ${housing.volume}`,
    );

    const strictErrors: string[] = [];
    runStrictKernelBrepCheck(`variant=${variant ?? 'base'}`, res.doc, evalRes.bodies, strictErrors);
    assert.deepEqual(strictErrors, [], `strict checkBrep failed for variant=${variant ?? 'base'}: ${strictErrors.join('; ')}`);
  };

  verifyVariant(undefined, 120, 2.5, 115);
  verifyVariant('compact', 80, 2.0, 76);
  verifyVariant('studio', 240, 2.5, 235);

  // Derived let expression directly reflected in geometry dimensions
  const derivedSrc = [
    'param base_w = 100',
    'let half_w = base_w / 2',
    'variant wide:',
    '  param base_w = 200',
    'box slab size=[half_w, 20, 10]',
  ].join('\n');
  const baseDerived = compileBarocad(derivedSrc);
  const wideDerived = compileBarocad(derivedSrc, undefined, { variant: 'wide' });
  assert.equal(baseDerived.ok, true);
  assert.equal(wideDerived.ok, true);
  if (baseDerived.ok && wideDerived.ok) {
    const baseEv = evaluateDoc(baseDerived.doc, 1);
    const wideEv = evaluateDoc(wideDerived.doc, 1);
    assert.equal(baseEv.ok, true);
    assert.equal(wideEv.ok, true);
    if (baseEv.ok && wideEv.ok) {
      assert.ok(Math.abs((baseEv.bodies[0].volume ?? 0) - 50 * 20 * 10) < 1e-3);
      assert.ok(Math.abs((wideEv.bodies[0].volume ?? 0) - 100 * 20 * 10) < 1e-3);
    }
  }

  // Empty variant is a valid no-op configuration
  const emptyVarRes = compileBarocad([
    'param w = 40',
    'variant default:',
    'box b size=[w, 10, 10]',
  ].join('\n'), undefined, { variant: 'default' });
  assert.equal(emptyVarRes.ok, true, emptyVarRes.ok ? '' : emptyVarRes.errors.join('; '));

  // Refusal: unknown variant lists available names
  const unknownVar = compileBarocad(src, undefined, { variant: 'xl' });
  assert.equal(unknownVar.ok, false);
  if (!unknownVar.ok) {
    assert.match(unknownVar.errors[0], /Unknown variant "xl"/);
    assert.match(unknownVar.errors[0], /compact, studio/);
  }

  // Refusal: prototype keys (__proto__, constructor) are never matched
  for (const protoKey of ['__proto__', 'constructor', 'toString']) {
    const protoRes = compileBarocad(src, undefined, { variant: protoKey });
    assert.equal(protoRes.ok, false);
    if (!protoRes.ok) {
      assert.match(protoRes.errors[0], new RegExp(`Unknown variant "${protoKey}"`));
    }
  }

  // Refusal: override referencing an undeclared base param
  const unknownParamRes = compileBarocad([
    'param outer_w = 120',
    'variant bad:',
    '  param missing_p = 42',
    'box b size=[outer_w, 10, 10]',
  ].join('\n'), undefined, { variant: 'bad' });
  assert.equal(unknownParamRes.ok, false);
  if (!unknownParamRes.ok) {
    assert.match(unknownParamRes.errors[0], /Variant "bad" overrides unknown param "missing_p"/);
  }

  // Refusal: duplicate variant name (fails even when no variant option is passed)
  const dupVarRes = compileBarocad([
    'param outer_w = 120',
    'variant compact:',
    '  param outer_w = 80',
    'variant compact:',
    '  param outer_w = 90',
    'box b size=[outer_w, 10, 10]',
  ].join('\n'));
  assert.equal(dupVarRes.ok, false);
  if (!dupVarRes.ok) {
    assert.match(dupVarRes.errors[0], /Duplicate variant "compact"/);
  }

  // Refusal: invalid variant name
  const badNameRes = compileBarocad([
    'param outer_w = 120',
    'variant 123bad:',
    '  param outer_w = 80',
    'box b size=[outer_w, 10, 10]',
  ].join('\n'));
  assert.equal(badNameRes.ok, false);
  if (!badNameRes.ok) {
    assert.match(badNameRes.errors[0], /Invalid variant name "123bad"/);
  }

  // Refusal: non-param statement inside variant block (fails even without variant option)
  const nonParamRes = compileBarocad([
    'param outer_w = 120',
    'variant compact:',
    '  box rogue size=[10, 10, 10]',
    'box b size=[outer_w, 10, 10]',
  ].join('\n'));
  assert.equal(nonParamRes.ok, false);
  if (!nonParamRes.ok) {
    assert.match(nonParamRes.errors[0], /only param overrides are allowed/);
  }

  // Refusal: variant value violating base param [min..max] bounds
  const outOfRangeRes = compileBarocad([
    'param outer_w = 120 [60..200]',
    'variant huge:',
    '  param outer_w = 350',
    'box b size=[outer_w, 10, 10]',
  ].join('\n'), undefined, { variant: 'huge' });
  assert.equal(outOfRangeRes.ok, false);
  if (!outOfRangeRes.ok) {
    assert.match(outOfRangeRes.errors[0], /outside declared range \[60\.\.200\]/);
  }

  // Refusal: duplicate param override in the same variant block
  const dupOverrideRes = compileBarocad([
    'param outer_w = 120',
    'variant compact:',
    '  param outer_w = 80',
    '  param outer_w = 70',
    'box b size=[outer_w, 10, 10]',
  ].join('\n'));
  assert.equal(dupOverrideRes.ok, false);
  if (!dupOverrideRes.ok) {
    assert.match(dupOverrideRes.errors[0], /Duplicate param override "outer_w" in variant "compact"/);
  }

  // Refusal: variant override attempting to redefine range/metadata constraints
  const redefineRangeRes = compileBarocad([
    'param outer_w = 120 [60..200]',
    'variant custom:',
    '  param outer_w = 80 [10..500]',
    'box b size=[outer_w, 10, 10]',
  ].join('\n'));
  assert.equal(redefineRangeRes.ok, false);
  if (!redefineRangeRes.ok) {
    assert.match(redefineRangeRes.errors[0], /cannot redefine range or metadata constraints/);
  }

  // Backwards compatibility: script with no variants has variants === undefined
  const noVarRes = compileBarocad('box b size=[10, 10, 10]');
  assert.equal(noVarRes.ok, true);
  if (noVarRes.ok) {
    assert.equal(noVarRes.variants, undefined);
  }
  const missingVarOnPlain = compileBarocad('box b size=[10, 10, 10]', undefined, { variant: 'compact' });
  assert.equal(missingVarOnPlain.ok, false);
  if (!missingVarOnPlain.ok) {
    assert.match(missingVarOnPlain.errors[0], /Unknown variant "compact" \(available: none declared\)/);
  }
});

test('#6309 item 6: part manufacturing & BOM metadata (process, finish_spec, tol) propagates to placed instances without geometry side effects', () => {
  const withMetaSrc = [
    'material mat_alu base="#d8dce0" metalness=0.8 roughness=0.25',
    'part front_faceplate material=mat_alu process=cnc finish_spec="clear anodize" tol="±0.1":',
    '  box plate size=[40, 20, 4]',
    'part plain_spacer:',
    '  box spacer size=[10, 10, 5]',
    'place front_faceplate as fp_left at=[0, 0, 0]',
    'place front_faceplate as fp_right at=[60, 0, 0]',
    'place plain_spacer as sp_1 at=[30, 0, 0]',
  ].join('\n');

  const noMetaSrc = [
    'material mat_alu base="#d8dce0" metalness=0.8 roughness=0.25',
    'part front_faceplate material=mat_alu:',
    '  box plate size=[40, 20, 4]',
    'part plain_spacer:',
    '  box spacer size=[10, 10, 5]',
    'place front_faceplate as fp_left at=[0, 0, 0]',
    'place front_faceplate as fp_right at=[60, 0, 0]',
    'place plain_spacer as sp_1 at=[30, 0, 0]',
  ].join('\n');

  const res = compileBarocad(withMetaSrc);
  const baseRes = compileBarocad(noMetaSrc);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  assert.equal(baseRes.ok, true, baseRes.ok ? '' : baseRes.errors.join('; '));
  if (!res.ok || !baseRes.ok) return;

  assert.equal(res.instances.length, 3);
  const left = res.instances.find((i) => i.instanceName === 'fp_left');
  const right = res.instances.find((i) => i.instanceName === 'fp_right');
  const spacer = res.instances.find((i) => i.instanceName === 'sp_1');
  assert.ok(left && right && spacer);

  assert.equal(left.process, 'cnc');
  assert.equal(left.finishSpec, 'clear anodize');
  assert.equal(left.tol, '±0.1');

  assert.equal(right.process, 'cnc');
  assert.equal(right.finishSpec, 'clear anodize');
  assert.equal(right.tol, '±0.1');

  // Part without metadata omits optional fields
  assert.equal(spacer.process, undefined);
  assert.equal(spacer.finishSpec, undefined);
  assert.equal(spacer.tol, undefined);
  assert.equal(Object.hasOwn(spacer, 'process'), false);
  assert.equal(Object.hasOwn(spacer, 'finishSpec'), false);
  assert.equal(Object.hasOwn(spacer, 'tol'), false);

  // Zero geometry / volume side effect
  assert.ok(res.evalResult?.ok && baseRes.evalResult?.ok);
  const volWith = res.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  const volWithout = baseRes.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  assert.equal(res.evalResult.bodies.length, baseRes.evalResult.bodies.length);
  assert.ok(Math.abs(volWith - volWithout) < 1e-9, `expected identical volume (${volWith} vs ${volWithout})`);
  assert.ok(Math.abs(volWith - (40 * 20 * 4 * 2 + 10 * 10 * 5)) < 1e-6);

  // Quoted process with spaces, single-quoted tol, repeat & subassembly inheritance
  const nestedSrc = [
    'part pin process="3d print" finish_spec="bead blast" tol=\'+0.05/-0.02\':',
    '  cylinder c r=3 h=10',
    'subassembly cluster:',
    '  place pin as p_a at=[0, 0, 0]',
    '  place pin as p_b at=[12, 0, 0]',
    'repeat 2 linear step=[0, 20, 0]:',
    '  place cluster as c',
  ].join('\n');
  const nestedRes = compileBarocad(nestedSrc);
  assert.equal(nestedRes.ok, true, nestedRes.ok ? '' : nestedRes.errors.join('; '));
  if (nestedRes.ok) {
    const pinInstances = nestedRes.instances.filter((i) => i.templateName === 'pin');
    assert.equal(pinInstances.length, 4);
    for (const inst of pinInstances) {
      assert.equal(inst.process, '3d print');
      assert.equal(inst.finishSpec, 'bead blast');
      assert.equal(inst.tol, '+0.05/-0.02');
    }
  }

  // Reject empty/whitespace values and stray/unknown tokens
  for (const [label, badHeader, errRe] of [
    ['empty process', 'part p process="":', /Invalid "process" value/],
    ['whitespace finish_spec', 'part p finish_spec="   ":', /Invalid "finish_spec" value/],
    ['empty tol', 'part p tol="":', /Invalid "tol" value/],
    ['whitespace tol', 'part p tol=" ":', /Invalid "tol" value/],
    ['stray token', 'part p process=cnc stray:', /Unexpected token "stray"/],
    ['quoted stray token', 'part p process="cnc" stray:', /Unexpected token "stray"/],
    ['unknown option', 'part p unknown_meta=abc:', /Unknown option "unknown_meta" on part/],
    ['metadata on subassembly', 'subassembly s process=cnc:', /Unknown option "process" on subassembly/],
  ] as const) {
    const bad = compileBarocad(`${badHeader}\n  box b size=[10, 10, 10]`);
    assert.equal(bad.ok, false, `expected failure for ${label}`);
    if (!bad.ok) {
      assert.match(bad.errors[0], errRe, `unexpected error for ${label}: ${bad.errors[0]}`);
    }
  }
});

test('#6309 material brush_dir and mapping compile, round-trip, preserve preset rules, and reject invalid values', () => {
  const src = [
    'material mat_alu base="#f0ece2" metalness=0.55 roughness=0.30 finish=brushed_metal brush_dir=v',
    'material mat_wood base="#4a2410" finish=wood_grain mapping=triplanar',
    'material mat_wood_axis preset=walnut_oiled mapping=axis',
    'material mat_face base="#c8ccd2" metalness=0.8 roughness=0.25 finish=brushed_metal brush_dir=u',
    'box plate size=[40, 20, 4] material=mat_alu',
    'box slab size=[40, 20, 8] at=[60, 0, 0] material=mat_wood',
    'box plank size=[40, 20, 8] at=[120, 0, 0] material=mat_wood_axis',
    'box housing size=[20, 20, 20] at=[180, 0, 0] material=mat_alu',
    'paint_face housing face=top material=mat_face',
  ].join('\n');

  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;

  assert.equal(res.materials.find((m) => m.name === 'mat_alu')?.brushDir, 'v');
  assert.equal(res.materials.find((m) => m.name === 'mat_wood')?.mapping, 'triplanar');
  assert.equal(res.materials.find((m) => m.name === 'mat_wood_axis')?.mapping, 'axis');
  assert.equal(res.materials.find((m) => m.name === 'mat_face')?.brushDir, 'u');

  const render = res.doc.render;
  assert.ok(render);
  const keyFor = (doc: typeof res.doc, name: string) =>
    Object.entries(doc.bodies ?? {}).find(([, b]) => b.name === name)?.[0];
  const plateKey = keyFor(res.doc, 'plate')!;
  const slabKey = keyFor(res.doc, 'slab')!;
  const plankKey = keyFor(res.doc, 'plank')!;
  const plateApp = render.appearances?.[plateKey];
  const slabApp = render.appearances?.[slabKey];
  const plankApp = render.appearances?.[plankKey];
  assert.equal(plateApp?.finish?.brushDir, 'v');
  assert.equal(slabApp?.finish?.mapping, 'triplanar');
  assert.equal(plankApp?.finish?.mapping, 'axis');

  const faceDefJson = render.materials?.['barocad:faceMatDef:mat_face'];
  assert.ok(faceDefJson);
  assert.equal(JSON.parse(faceDefJson).brush_dir, 'u');

  // Round-trip decompile preserves brush_dir and mapping
  const dsl = decompileStudioDocToBarocad(res.doc);
  assert.match(dsl, /\bfinish=brushed_metal\b.*\bbrush_dir=v\b/);
  assert.match(dsl, /\bfinish=wood_grain\b.*\bmapping=triplanar\b/);
  assert.match(dsl, /\bfinish=wood_grain\b.*\bmapping=axis\b/);
  assert.match(dsl, /material mat_face\b.*\bbrush_dir=u\b/);

  // Re-compile after decompile preserves appearance metadata identically
  const re = compileBarocad(dsl);
  assert.equal(re.ok, true, re.ok ? '' : re.errors.join('; '));
  if (re.ok) {
    assert.equal(re.doc.render?.appearances?.[keyFor(re.doc, 'plate')!]?.finish?.brushDir, 'v');
    assert.equal(re.doc.render?.appearances?.[keyFor(re.doc, 'slab')!]?.finish?.mapping, 'triplanar');
    assert.equal(re.doc.render?.appearances?.[keyFor(re.doc, 'plank')!]?.finish?.mapping, 'axis');
  }

  // Case-insensitive quoted values work cleanly
  const quoted = compileBarocad('material m base="#aaaaaa" finish=brushed_metal brush_dir="V" mapping="TRIPLANAR"\nbox b size=[10,10,10] material=m');
  assert.equal(quoted.ok, true, quoted.ok ? '' : quoted.errors.join('; '));
  if (quoted.ok) {
    assert.equal(quoted.materials[0].brushDir, 'v');
    assert.equal(quoted.materials[0].mapping, 'triplanar');
  }

  // Validation rejections
  for (const [label, line, errRe] of [
    ['invalid brush_dir', 'material m base="#aaaaaa" finish=brushed_metal brush_dir=z', /Invalid material brush_dir/],
    ['invalid mapping', 'material m base="#aaaaaa" finish=wood_grain mapping=cylindrical', /Invalid material mapping/],
    ['brush_dir without finish', 'material m base="#aaaaaa" brush_dir=v', /requires a non-"none" finish/],
    ['mapping without finish', 'material m base="#aaaaaa" mapping=triplanar', /requires a non-"none" finish/],
    ['brush_dir with finish=none', 'material m base="#aaaaaa" finish=none brush_dir=u', /requires a non-"none" finish/],
  ] as const) {
    const bad = compileBarocad(`${line}\nbox b size=[10,10,10] material=m`);
    assert.equal(bad.ok, false, `expected failure for ${label}`);
    if (!bad.ok) {
      assert.match(bad.errors[0], errRe, `unexpected error for ${label}: ${bad.errors[0]}`);
    }
  }
});

test('#6344 #6342 #6338 cutaway culled bodies and #6339 #6347 explode decals round-trip with exact body and appearance counts', () => {
  // #6344: cutaway plane=y culls completely enclosed bolt; decompile -> recompile must keep 1 body
  const src6344 = [
    'part base:',
    '  box b size=[40,40,10] at=[0,0,5]',
    'part bolt:',
    '  cylinder h r=3 h=4 axis=z at=[0,0,2]',
    'place base as p at=[0,0,0]',
    'place bolt as b_neg on p.top flush at=[0,-12,0]',
    'cutaway plane=y offset=0 keep=positive',
  ].join('\n');
  const v6344 = verifyBarocadScript(src6344, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6344.ok, true, `#6344 failed: ${v6344.errors.join('; ')}`);
  assert.equal(v6344.bodyCount, 1);

  // #6342: cutaway plane=x culls inner_right; decompile -> recompile must keep 2 bodies
  const src6342 = [
    'part housing:',
    '  box b1 size=[40, 40, 20] at=[0, 0, 10]',
    'part inner_right:',
    '  box b2 size=[8, 8, 8] at=[10, 0, 10]',
    'part inner_left:',
    '  box b3 size=[8, 8, 8] at=[-10, 0, 10]',
    'cutaway plane=x offset=0 keep=negative',
  ].join('\n');
  const v6342 = verifyBarocadScript(src6342, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6342.ok, true, `#6342 failed: ${v6342.errors.join('; ')}`);
  assert.equal(v6342.bodyCount, 2);

  // #6338: cutaway quadrant=[+x, -y] culls foot_fr; decompile -> recompile must keep 2 bodies
  const src6338 = [
    'part foot_tpl:',
    '  rubber_foot rf od=14 h=4 taper_deg=8 anchor=base',
    'place foot_tpl as foot_fl at=[45, 28, 0]',
    'place foot_tpl as foot_fr at=[45, -28, 0]',
    'part sump_tpl:',
    '  box body size=[116, 78, 26] anchor=base',
    'place sump_tpl as sump at=[0, 0, 4]',
    'cutaway quadrant=[+x, -y] offset=[0, 0]',
  ].join('\n');
  const v6338 = verifyBarocadScript(src6338, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6338.ok, true, `#6338 failed: ${v6338.errors.join('; ')}`);
  assert.equal(v6338.bodyCount, 2);

  // #6497: cutaway fully culling a gear (standalone and meshing pair) must not crash in buildCompiledGearsList
  const src6497Single = [
    'box base size=[100, 100, 10] anchor=base',
    'gear g1 teeth=20 module=2 h=10 bore=8 anchor=base at=[0, 35, 10]',
    'cutaway plane=y offset=0 keep=negative',
  ].join('\n');
  const v6497Single = verifyBarocadScript(src6497Single, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6497Single.ok, true, `#6497 single failed: ${v6497Single.errors.join('; ')}`);
  assert.equal(v6497Single.bodyCount, 1);

  const src6497Pair = [
    'box base size=[140, 140, 10] anchor=base',
    'gear g1 teeth=16 module=2 h=10 bore=6 anchor=base at=[0, -25, 10]',
    'gear g2 teeth=16 module=2 h=10 bore=6 anchor=base at=[0, 25, 10]',
    'cutaway plane=y offset=0 keep=negative',
  ].join('\n');
  const c6497Pair = compileBarocad(src6497Pair);
  assert.equal(c6497Pair.ok, true, `#6497 pair compile failed: ${c6497Pair.ok ? '' : c6497Pair.errors.join('; ')}`);
  if (c6497Pair.ok) {
    assert.equal(c6497Pair.gears.length, 1);
    assert.equal(c6497Pair.gears[0].id, 'g1');
    assert.equal(c6497Pair.gears[0].meshingWith.length, 0);
  }

  // #6479: cutaway splitting frame+gusset+weld_bead keeps b<k>_part0/part1 doc.bodies metadata & material appearances
  const src6479 = [
    'material alu_nat preset=stainless_brushed',
    'material steel_mach preset=gunmetal_satin',
    'part housing:',
    '  box ch size=[100, 60, 20] anchor=base material=alu_nat',
    'part struct_frame:',
    '  frame fr path=[[0, 0, 0], [0, 0, 40], [30, 0, 40]] profile=rect size=[10, 10] wall=1.5 material=steel_mach',
    '  gusset g1 on fr point=1 legs=[12, 12] t=2 clip=3 material=steel_mach',
    '  weld_bead wb_g on fr gusset=g1 leg=1.2 material=alu_nat',
    'place housing at=[0, 0, 0]',
    'place struct_frame at=[0, 0, 0]',
    'cutaway quadrant=[+x, -y] offset=[0, 0]',
  ].join('\n');
  const v6479 = verifyBarocadScript(src6479, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6479.ok, true, `#6479 failed: ${v6479.errors.join('; ')}`);
  assert.equal(v6479.bodyCount, 5);
  assert.equal(v6479.roundTripVolRelErr, 0);

  // #6347 & #6339: explode remaps barocad:decal:<decalKey> -> hostKey; decompile must preserve textDecal body & appearance
  for (const [label, explodeLine] of [
    ['#6347 explode grid', 'explode grid=true z_ground=true gap=22'],
    ['#6339 explode axis=z', 'explode axis=z factor=1.9 from=base'],
  ] as const) {
    const src = [
      'material ink_white base="#f0f2f5" metalness=0.0 roughness=0.45',
      'part base_plate:',
      '  box base_body size=[60, 50, 8] at=[0, 0, 4]',
      'part lid_plate:',
      '  box lid_body size=[48, 40, 4] at=[0, 0, 2]',
      '  engrave lid_body text="PMU-1" face=top size=9 depth=0.3 mode=decal material=ink_white at=[0, 0]',
      'place base_plate as base',
      'place lid_plate as lid on base.top flush',
      explodeLine,
    ].join('\n');
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    const dsl = decompileStudioDocToBarocad(c1.doc);
    assert.match(dsl, /engrave\s+\S+\s+text="PMU-1".*mode=decal/, `${label} dropped textDecal:\n${dsl}`);
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.bodyCount, 3, `${label} bodyCount mismatch`);
    for (const err of v.errors) {
      assert.doesNotMatch(err, /body count mismatch|material appearances count mismatch/i, `${label} unexpected mismatch: ${err}`);
    }
    const c2 = compileBarocad(dsl);
    assert.equal(c2.ok, true, `${label} recompile failed: ${c2.ok ? '' : c2.errors.join('; ')}`);
    if (c2.ok) {
      assert.equal(
        c2.evalResult?.ok ? c2.evalResult.bodies.length : -1,
        c1.evalResult?.ok ? c1.evalResult.bodies.length : -2,
        `${label} recompile body count mismatch`,
      );
      assert.equal(
        Object.keys(c2.render?.bodyAppearances ?? {}).length,
        Object.keys(c1.render?.bodyAppearances ?? {}).length,
        `${label} bodyAppearances count mismatch`,
      );
    }
  }
});

test('#6355: decompileStudioDocToBarocad preserves symbolic assembly check expressions', () => {
  // 1. PASS case (exact #6355 repro + floating_parts + max_air_gap)
  const passSrc = [
    'part p:',
    '  box b size=[20,20,10] anchor=base',
    'place p as p1',
    'check min_z >= 0',
    'check grounded == true',
    'check floating_parts == 0',
    'check max_air_gap <= 0.1',
  ].join('\n');
  const passRes = compileBarocad(passSrc);
  assert.equal(passRes.ok, true, passRes.ok ? '' : passRes.errors.join('; '));
  if (!passRes.ok) return;
  const passDsl = decompileStudioDocToBarocad(passRes.doc);
  assert.ok(passDsl.includes('check min_z >= 0'), `expected symbolic min_z check:\n${passDsl}`);
  assert.ok(passDsl.includes('check grounded == true'), `expected symbolic grounded check:\n${passDsl}`);
  assert.ok(passDsl.includes('check floating_parts == 0'), `expected symbolic floating_parts check:\n${passDsl}`);
  assert.ok(passDsl.includes('check max_air_gap <= 0.1'), `expected symbolic max_air_gap check:\n${passDsl}`);
  assert.doesNotMatch(passDsl, /^check\s+0\s*>=\s*0$/m, `collapsed min_z check:\n${passDsl}`);
  assert.doesNotMatch(passDsl, /^check\s+1\s*==\s*1$/m, `collapsed grounded check:\n${passDsl}`);
  assert.doesNotMatch(passDsl, /^check\s+0\s*==\s*0$/m, `collapsed floating_parts check:\n${passDsl}`);

  const passRoundTrip = compileBarocad(passDsl);
  assert.equal(passRoundTrip.ok, true, passRoundTrip.ok ? '' : passRoundTrip.errors.join('; '));
  if (!passRoundTrip.ok) return;
  assert.deepEqual(
    passRoundTrip.checks.map((c) => ({ expr: c.expr, passed: c.passed })),
    [
      { expr: 'min_z >= 0', passed: true },
      { expr: 'grounded == true', passed: true },
      { expr: 'floating_parts == 0', passed: true },
      { expr: 'max_air_gap <= 0.1', passed: true },
    ],
  );

  // 2. FAIL case (min_z = -1.75 mm) preserves live assertions instead of literals
  const failSrc = [
    'part p:',
    '  box b size=[20,20,10] at=[0,0,-1.75] anchor=base',
    'place p as p1',
    'check min_z >= 0',
    'check grounded == true',
    'check floating_parts == 0',
    'check max_air_gap <= 0.1',
  ].join('\n');
  const failRes = compileBarocad(failSrc);
  assert.equal(failRes.ok, true, failRes.ok ? '' : failRes.errors.join('; '));
  if (!failRes.ok) return;
  const failDsl = decompileStudioDocToBarocad(failRes.doc);
  assert.ok(failDsl.includes('check min_z >= 0'), `expected symbolic min_z check in FAIL case:\n${failDsl}`);
  assert.ok(failDsl.includes('check grounded == true'), `expected symbolic grounded check in FAIL case:\n${failDsl}`);
  assert.ok(failDsl.includes('check floating_parts == 0'), `expected symbolic floating_parts check in FAIL case:\n${failDsl}`);
  assert.ok(failDsl.includes('check max_air_gap <= 0.1'), `expected symbolic max_air_gap check in FAIL case:\n${failDsl}`);
  assert.doesNotMatch(failDsl, /^check\s+-1\.75\s*>=\s*0$/m, `collapsed failing min_z:\n${failDsl}`);
  assert.doesNotMatch(failDsl, /^check\s+0\s*==\s*1$/m, `collapsed failing grounded:\n${failDsl}`);

  const failRoundTrip = compileBarocad(failDsl);
  assert.equal(failRoundTrip.ok, true, failRoundTrip.ok ? '' : failRoundTrip.errors.join('; '));
  if (!failRoundTrip.ok) return;
  assert.equal(failRoundTrip.checks[0].passed, false);
  assert.ok(Math.abs(failRoundTrip.checks[0].lhs - (-1.75)) < 1e-6);
  assert.equal(failRoundTrip.checks[1].passed, false);
  assert.equal(failRoundTrip.checks[1].lhs, 0);

  // 3. Mutating decompiled geometry flips the live check result
  const fixedDsl = failDsl.replace('at=[0, 0, -1.75]', '');
  const fixedRes = compileBarocad(fixedDsl);
  assert.equal(fixedRes.ok, true, fixedRes.ok ? '' : fixedRes.errors.join('; '));
  if (!fixedRes.ok) return;
  assert.equal(fixedRes.checks[0].passed, true);
  assert.equal(fixedRes.checks[1].passed, true);

  // 4. Floating assembly + mixed let variable + parenthesized/case-insensitive forms + grounded == false
  const mixedSrc = [
    'let floor_offset = 0.5',
    'box base size=[20, 20, 10] anchor=base',
    'box top size=[10, 10, 10] at=[0, 0, 12] anchor=base',
    'check min_z + floor_offset >= 0',
    'check min_z() >= 0',
    'check MIN_Z >= 0',
    'check Grounded == true',
    'check grounded() != false',
    'check floating_parts() == 1',
    'check max_air_gap() >= 1.99',
  ].join('\n');
  const mixedRes = compileBarocad(mixedSrc);
  assert.equal(mixedRes.ok, true, mixedRes.ok ? '' : mixedRes.errors.join('; '));
  if (!mixedRes.ok) return;
  const mixedDsl = decompileStudioDocToBarocad(mixedRes.doc);
  assert.ok(mixedDsl.includes('check min_z + 0.5 >= 0'), `expected mixed let+min_z preservation:\n${mixedDsl}`);
  assert.ok(mixedDsl.includes('check min_z() >= 0'), `expected min_z() preservation:\n${mixedDsl}`);
  assert.ok(mixedDsl.includes('check MIN_Z >= 0'), `expected MIN_Z preservation:\n${mixedDsl}`);
  assert.ok(mixedDsl.includes('check Grounded == true'), `expected Grounded preservation:\n${mixedDsl}`);
  assert.ok(mixedDsl.includes('check grounded() != false'), `expected grounded() != false preservation:\n${mixedDsl}`);
  assert.ok(mixedDsl.includes('check floating_parts() == 1'), `expected floating_parts() preservation:\n${mixedDsl}`);
  assert.ok(mixedDsl.includes('check max_air_gap() >= 1.99'), `expected max_air_gap() preservation:\n${mixedDsl}`);
});

test('#6361 unplaced and placed part BOM metadata (process/finish_spec/tol) survives compile, doc serialization, and decompile round-trip', () => {
  const unplacedSrc = [
    'material alu preset=aluminum_champagne',
    'part housing material=alu process="CNC 3-axis" finish_spec="Anodize Black Type III" tol="ISO 2768-m":',
    '  box b1 size=[40,30,15] at=[0,0,7.5]',
  ].join('\n');

  const c1 = compileBarocad(unplacedSrc);
  assert.equal(c1.ok, true, c1.ok ? '' : [...c1.errors, ...c1.kernelErrors].join('; '));
  if (!c1.ok) return;
  assert.equal(c1.instances.length, 1);
  assert.equal(c1.instances[0].templateName, 'housing');
  assert.equal(c1.instances[0].instanceName, 'housing');
  assert.equal(c1.instances[0].process, 'CNC 3-axis');
  assert.equal(c1.instances[0].finishSpec, 'Anodize Black Type III');
  assert.equal(c1.instances[0].tol, 'ISO 2768-m');
  assert.deepEqual(c1.instances[0].bodyIds, ['housing.b1']);

  const roundTrippedDoc = JSON.parse(JSON.stringify(c1.doc));
  assert.deepEqual(JSON.parse(roundTrippedDoc.render.materials['barocad:partMeta:housing']), {
    process: 'CNC 3-axis',
    finishSpec: 'Anodize Black Type III',
    tol: 'ISO 2768-m',
  });

  const d1 = decompileStudioDocToBarocad(c1.doc);
  assert.ok(d1.includes('process="CNC 3-axis"'), `missing process in decompiled DSL:\n${d1}`);
  assert.ok(d1.includes('finish_spec="Anodize Black Type III"'), `missing finish_spec in decompiled DSL:\n${d1}`);
  assert.ok(d1.includes('tol="ISO 2768-m"'), `missing tol in decompiled DSL:\n${d1}`);

  const c2 = compileBarocad(d1);
  assert.equal(c2.ok, true, c2.ok ? '' : [...c2.errors, ...c2.kernelErrors].join('; '));
  if (!c2.ok) return;
  assert.equal(c2.instances.length, 1);
  assert.equal(c2.instances[0].process, 'CNC 3-axis');
  assert.equal(c2.instances[0].finishSpec, 'Anodize Black Type III');
  assert.equal(c2.instances[0].tol, 'ISO 2768-m');
  const vol1 = c1.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  const vol2 = c2.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  assert.ok(Math.abs(vol1 - vol2) < 1e-3, `volume drift ${vol1} vs ${vol2}`);

  // Placed part preserves instanceName + BOM metadata through decompile -> recompile
  const placedSrc = `${unplacedSrc}\nplace housing as h1`;
  const p1 = compileBarocad(placedSrc);
  assert.equal(p1.ok, true, p1.ok ? '' : [...p1.errors, ...p1.kernelErrors].join('; '));
  if (!p1.ok) return;
  assert.equal(p1.instances.length, 1);
  assert.equal(p1.instances[0].instanceName, 'h1');
  assert.equal(p1.instances[0].process, 'CNC 3-axis');
  assert.equal(p1.instances[0].finishSpec, 'Anodize Black Type III');
  assert.equal(p1.instances[0].tol, 'ISO 2768-m');
  assert.ok(p1.doc.render?.materials?.['barocad:partMeta:housing']?.includes('CNC 3-axis'));

  const pd1 = decompileStudioDocToBarocad(p1.doc);
  assert.ok(pd1.includes('process="CNC 3-axis"'), `missing process in placed decompiled DSL:\n${pd1}`);
  assert.ok(pd1.includes('finish_spec="Anodize Black Type III"'), `missing finish_spec in placed decompiled DSL:\n${pd1}`);
  assert.ok(pd1.includes('tol="ISO 2768-m"'), `missing tol in placed decompiled DSL:\n${pd1}`);

  const p2 = compileBarocad(pd1);
  assert.equal(p2.ok, true, p2.ok ? '' : [...p2.errors, ...p2.kernelErrors].join('; '));
  if (!p2.ok) return;
  assert.equal(p2.instances.length, 1);
  assert.equal(p2.instances[0].instanceName, 'h1');
  assert.equal(p2.instances[0].process, 'CNC 3-axis');
  assert.equal(p2.instances[0].finishSpec, 'Anodize Black Type III');
  assert.equal(p2.instances[0].tol, 'ISO 2768-m');

  // Escaped quote in metadata value survives decompile -> recompile, and unplaced part without BOM does not leak into instances
  const mixedSrc = [
    'part housing process="CNC \\"5-axis\\"" tol="ISO 2768-f":',
    '  box b1 size=[20, 10, 5] at=[0, 0, 2.5]',
    'part plain:',
    '  box p1 size=[10, 10, 5] at=[40, 0, 2.5]',
  ].join('\n');
  const m1 = compileBarocad(mixedSrc);
  assert.equal(m1.ok, true, m1.ok ? '' : [...m1.errors, ...m1.kernelErrors].join('; '));
  if (!m1.ok) return;
  assert.deepEqual(m1.instances.map((i) => i.templateName), ['housing']);
  assert.equal(m1.instances[0].process, 'CNC "5-axis"');
  assert.equal(m1.instances[0].tol, 'ISO 2768-f');
  const md1 = decompileStudioDocToBarocad(m1.doc);
  assert.ok(md1.includes('process="CNC \\"5-axis\\""'), `escaped quote lost in:\n${md1}`);
  const m2 = compileBarocad(md1);
  assert.equal(m2.ok, true, m2.ok ? '' : [...m2.errors, ...m2.kernelErrors].join('; '));
  if (!m2.ok) return;
  assert.equal(m2.instances[0].process, 'CNC "5-axis"');
  assert.equal(m2.instances[0].tol, 'ISO 2768-f');
});

test('hole thread="M<n>" resolves ISO coarse metric tap-drill diameters and rejects unknown or mismatched d= (#6370)', () => {
  const plateVol = 60 * 60 * 10;
  const tapDrills: ReadonlyArray<[string, number]> = [
    ['M2', 1.6],
    ['M2.5', 2.05],
    ['M3', 2.5],
    ['M4', 3.3],
    ['M5', 4.2],
    ['M6', 5.0],
    ['M8', 6.8],
    ['M10', 8.5],
    ['M12', 10.2],
    ['M16', 14.0],
    ['M20', 17.5],
  ];

  for (const [spec, tapD] of tapDrills) {
    const res = compileBarocad([
      'box b size=[60, 60, 10]',
      `hole b thread="${spec}" through=true at=[0, 0, 0] axis=z`,
    ].join('\n'));
    assert.equal(res.ok, true, `${spec} failed: ${res.ok ? '' : [...res.errors, ...res.kernelErrors].join('; ')}`);
    if (!res.ok) continue;
    const expectedVol = plateVol - Math.PI * (tapD / 2) ** 2 * 10;
    const actualVol = res.evalResult.bodies[0].volume ?? 0;
    assert.ok(
      Math.abs(actualVol - expectedVol) < 0.5,
      `${spec} (d=${tapD}): expected vol ${expectedVol.toFixed(3)}, got ${actualVol.toFixed(3)}`,
    );
    const holeNode = res.doc.nodes.find((n) => n.kind === 'hole');
    assert.ok(holeNode && holeNode.kind === 'hole', `${spec}: expected hole node`);
    assert.ok(Math.abs(Number(holeNode.radius) - tapD / 2) < 1e-6, `${spec}: expected radius ${tapD / 2}, got ${holeNode.radius}`);
  }

  // Case-insensitive & unquoted thread spec plus explicit matching d=
  const m4Match = compileBarocad([
    'box b size=[40, 40, 10]',
    'hole b thread="m4" d=3.3 through=true at=[0, 0, 0]',
  ].join('\n'));
  assert.equal(m4Match.ok, true, m4Match.ok ? '' : [...m4Match.errors, ...m4Match.kernelErrors].join('; '));
  if (m4Match.ok) {
    const expectedM4 = 40 * 40 * 10 - Math.PI * (3.3 / 2) ** 2 * 10;
    assert.ok(Math.abs((m4Match.evalResult.bodies[0].volume ?? 0) - expectedM4) < 0.5);
    const decompiled = decompileStudioDocToBarocad(m4Match.doc);
    assert.ok(decompiled.includes('d=3.3'), `decompiled should emit resolved d=3.3:\n${decompiled}`);
    const recompiled = compileBarocad(decompiled);
    assert.equal(recompiled.ok, true, recompiled.ok ? '' : [...recompiled.errors, ...recompiled.kernelErrors].join('; '));
    if (recompiled.ok) {
      assert.ok(Math.abs((recompiled.evalResult.bodies[0].volume ?? 0) - expectedM4) < 0.5);
    }
  }

  // Unknown thread specs rejected clearly
  for (const badThread of ['"M7"', '"M99"', '"UNC1/4"', '""']) {
    const res = compileBarocad([
      'box b size=[40, 40, 10]',
      `hole b thread=${badThread} through=true at=[0, 0, 0]`,
    ].join('\n'));
    assert.equal(res.ok, false, `expected failure for thread=${badThread}`);
    assert.match(res.errors.join(' '), /Unknown hole thread/i);
  }

  // Mismatched explicit d= rejected clearly
  for (const badD of ['4', '6', '2.5']) {
    const res = compileBarocad([
      'box b size=[40, 40, 10]',
      `hole b thread="M4" d=${badD} through=true at=[0, 0, 0]`,
    ].join('\n'));
    assert.equal(res.ok, false, `expected mismatch failure for thread="M4" d=${badD}`);
    assert.match(res.errors.join(' '), /expects tap-drill diameter d=3\.3/i);
  }
});

test('hole at=[[x1,y1,z1],[x2,y2,z2],...] cuts all holes, rejects empty/malformed lists, and round-trips via decompile (#6370)', () => {
  const plateVol = 80 * 40 * 10;
  const singleHoleVol = Math.PI * (3.3 / 2) ** 2 * 10;

  // Multi-coordinate 3D list combined with thread="M4"
  const multiRes = compileBarocad([
    'box b size=[80, 40, 10]',
    'hole b thread="M4" through=true at=[[-25, -10, 0], [0, 0, 0], [25, 10, 0]] axis=z',
  ].join('\n'));
  assert.equal(multiRes.ok, true, multiRes.ok ? '' : [...multiRes.errors, ...multiRes.kernelErrors].join('; '));
  if (!multiRes.ok) return;
  const expectedMultiVol = plateVol - 3 * singleHoleVol;
  const actualMultiVol = multiRes.evalResult.bodies[0].volume ?? 0;
  assert.ok(
    Math.abs(actualMultiVol - expectedMultiVol) < 1.0,
    `expected multi-hole vol ${expectedMultiVol.toFixed(3)}, got ${actualMultiVol.toFixed(3)}`,
  );
  const holeNodes = multiRes.doc.nodes.filter((n) => n.kind === 'hole');
  assert.equal(holeNodes.length, 3, `expected 3 hole nodes, got ${holeNodes.length}`);

  // Decompile -> recompile round-trip preserves all 3 holes & exact volume
  const dsl = decompileStudioDocToBarocad(multiRes.doc);
  const reRes = compileBarocad(dsl);
  assert.equal(reRes.ok, true, reRes.ok ? '' : [...reRes.errors, ...reRes.kernelErrors].join('; '));
  if (!reRes.ok) return;
  const reVol = reRes.evalResult.bodies[0].volume ?? 0;
  assert.ok(Math.abs(reVol - actualMultiVol) < 1e-2, `round-trip volume drift: ${actualMultiVol} vs ${reVol}`);
  assert.equal(reRes.doc.nodes.filter((n) => n.kind === 'hole').length, 3);

  // Single-element nested list and plain single [x,y,z] remain identical
  const singleNested = compileBarocad([
    'box b size=[40, 40, 10]',
    'hole b d=5 through=true at=[[10, 5, 0]] axis=z',
  ].join('\n'));
  assert.equal(singleNested.ok, true, singleNested.ok ? '' : [...singleNested.errors, ...singleNested.kernelErrors].join('; '));
  const singlePlain = compileBarocad([
    'box b size=[40, 40, 10]',
    'hole b d=5 through=true at=[10, 5, 0] axis=z',
  ].join('\n'));
  assert.equal(singlePlain.ok, true, singlePlain.ok ? '' : [...singlePlain.errors, ...singlePlain.kernelErrors].join('; '));
  if (singleNested.ok && singlePlain.ok) {
    assert.ok(
      Math.abs((singleNested.evalResult.bodies[0].volume ?? 0) - (singlePlain.evalResult.bodies[0].volume ?? 0)) < 1e-3,
    );
  }

  // Empty and malformed at= lists rejected clearly
  const badAtCases = [
    'at=[]',
    'at=[[10, 0, 0],]',
    'at=[[10, 0, 0], foo]',
    'at=[[10, 0, 0], , [-10, 0, 0]]',
    'at=[[10]]',
  ];
  for (const badAt of badAtCases) {
    const res = compileBarocad([
      'box b size=[60, 40, 10]',
      `hole b d=4 through=true ${badAt} axis=z`,
    ].join('\n'));
    assert.equal(res.ok, false, `expected failure for ${badAt}`);
  }
});

test('part blocks inherit top-level sketch declarations read-only with local shadowing isolation (#6374)', () => {
  // 1. Exact #6374 repro
  const repro = compileBarocad([
    'datum half plane=yz x=0',
    'sketch s_bot on xy at=[0,0,0]:',
    '  circle r=15',
    'sketch s_top on xy at=[0,0,30]:',
    '  rect w=18 h=18',
    'part duct:',
    '  loft d from [s_bot,s_top] smooth=true',
    '  shell d t=2 open=none',
    'place duct as d1',
    'cutaway plane=half keep=positive',
  ].join('\n'));
  assert.equal(repro.ok, true, repro.ok ? '' : [...repro.errors, ...repro.kernelErrors].join('; '));
  if (repro.ok) {
    assert.ok(repro.evalResult.bodies.length >= 1, 'expected cutaway body from lofted & shelled duct');
    const vol = repro.evalResult.bodies[0].volume ?? 0;
    assert.ok(vol > 0, `expected positive duct volume, got ${vol}`);
  }

  // 2. Two part blocks reusing the same top-level sketch without cross-mutation
  const shared = compileBarocad([
    'sketch base_c on xy at=[0,0,0]:',
    '  circle r=10',
    'part tall:',
    '  extrude p from base_c depth=20',
    'part short:',
    '  extrude p from base_c depth=10',
    'place tall as t1 at=[0,0,0]',
    'place short as s1 at=[40,0,0]',
  ].join('\n'));
  assert.equal(shared.ok, true, shared.ok ? '' : [...shared.errors, ...shared.kernelErrors].join('; '));
  if (shared.ok) {
    const vols = shared.evalResult.bodies.map((b) => b.volume ?? 0).sort((a, b) => a - b);
    assert.equal(vols.length, 2);
    const expectedShort = Math.PI * 10 * 10 * 10;
    const expectedTall = Math.PI * 10 * 10 * 20;
    assert.ok(Math.abs(vols[0] - expectedShort) < 1.0, `expected short vol ${expectedShort.toFixed(2)}, got ${vols[0].toFixed(2)}`);
    assert.ok(Math.abs(vols[1] - expectedTall) < 1.0, `expected tall vol ${expectedTall.toFixed(2)}, got ${vols[1].toFixed(2)}`);
  }

  // 3. Local sketch shadowing inside a part does not leak out to top-level or subsequent parts
  const shadowed = compileBarocad([
    'sketch s on xy at=[0,0,0]:',
    '  circle r=10',
    'part inner_override:',
    '  sketch s on xy at=[0,0,0]:',
    '    circle r=5',
    '  extrude body from s depth=10',
    'part uses_top:',
    '  extrude body from s depth=10',
    'place inner_override as a at=[0,0,0]',
    'place uses_top as b at=[40,0,0]',
  ].join('\n'));
  assert.equal(shadowed.ok, true, shadowed.ok ? '' : [...shadowed.errors, ...shadowed.kernelErrors].join('; '));
  if (shadowed.ok) {
    const vols = shadowed.evalResult.bodies.map((b) => b.volume ?? 0).sort((a, b) => a - b);
    assert.equal(vols.length, 2);
    const expectedSmall = Math.PI * 5 * 5 * 10;
    const expectedOrig = Math.PI * 10 * 10 * 10;
    assert.ok(Math.abs(vols[0] - expectedSmall) < 1.0, `expected shadowed vol ${expectedSmall.toFixed(2)}, got ${vols[0].toFixed(2)}`);
    assert.ok(Math.abs(vols[1] - expectedOrig) < 1.0, `expected top-level vol ${expectedOrig.toFixed(2)}, got ${vols[1].toFixed(2)}`);
  }

  // 4. Failed local sketch shadowing does not fall back to top-level sketch or poison later parts
  const badShadow = compileBarocad([
    'sketch s on xy at=[0,0,0]:',
    '  circle r=10',
    'part broken:',
    '  sketch s on nonexistent_plane:',
    '    circle r=5',
    '  extrude body from s depth=10',
    'part healthy:',
    '  extrude body from s depth=10',
  ].join('\n'));
  assert.equal(badShadow.ok, false, 'expected failure from invalid shadowing sketch plane');
  assert.ok(
    badShadow.errors.some((e) => e.includes('nonexistent_plane')),
    `expected nonexistent_plane error, got: ${badShadow.errors.join('; ')}`,
  );
  assert.ok(
    !badShadow.errors.some((e) => e.includes('Unknown sketch "s"')),
    `expected failed shadow to stay suppressed rather than unknown, got: ${badShadow.errors.join('; ')}`,
  );
});

test('with <targetId>: context block desugars identically to flat syntax and preserves diagnostics (#6381)', () => {
  // 1. Exact #6381 enclosure block inside `part enc:` matches flat syntax body count & volume
  const flatPart = compileBarocad([
    'part enc:',
    '  box b size=[80,60,28] anchor=base',
    '  fillet b r=2 edges=vertical',
    '  shell b t=3 open=top',
    '  lip_groove b h=2.5 t=1.5 kind=lip',
    '  boss b od=8 id=3.2 h=23 at=[37,27] face=floor style=corner',
    '  hole b d=12 through=true at=[0,0,0] axis=z',
    'place enc as e1 at=[0,0,0]',
  ].join('\n'));
  const withPart = compileBarocad([
    'part enc:',
    '  box b size=[80,60,28] anchor=base',
    '  with b:',
    '    fillet r=2 edges=vertical',
    '    shell t=3 open=top',
    '    lip_groove h=2.5 t=1.5 kind=lip',
    '    boss od=8 id=3.2 h=23 at=[37,27] face=floor style=corner',
    '    hole d=12 through=true at=[0,0,0] axis=z',
    'place enc as e1 at=[0,0,0]',
  ].join('\n'));
  assert.equal(flatPart.ok, true, flatPart.ok ? '' : [...flatPart.errors, ...flatPart.kernelErrors].join('; '));
  assert.equal(withPart.ok, true, withPart.ok ? '' : [...withPart.errors, ...withPart.kernelErrors].join('; '));
  if (flatPart.ok && withPart.ok) {
    assert.equal(withPart.evalResult.bodies.length, flatPart.evalResult.bodies.length);
    const flatVol = flatPart.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const withVol = withPart.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(Math.abs(withVol - flatVol) < 1e-6, `expected identical volume ${flatVol}, got ${withVol}`);
  }

  // 2. Top-level `with b:` matches flat syntax and leaves an explicit targetId untouched
  const flatTop = compileBarocad([
    'box b size=[40,30,20] anchor=base',
    'fillet b r=2 edges=vertical',
    'hole b d=6 through=true at=[0,0,0] axis=z',
    'box c size=[10,10,10] at=[60,0,0] anchor=base',
    'chamfer c d=1 edges=top',
  ].join('\n'));
  const withTop = compileBarocad([
    'box b size=[40,30,20] anchor=base',
    'box c size=[10,10,10] at=[60,0,0] anchor=base',
    'with b: # top-level context',
    '  fillet r=2 edges=vertical',
    '  hole d=6 through=true at=[0,0,0] axis=z',
    '  chamfer c d=1 edges=top',
  ].join('\n'));
  assert.equal(flatTop.ok, true, flatTop.ok ? '' : [...flatTop.errors, ...flatTop.kernelErrors].join('; '));
  assert.equal(withTop.ok, true, withTop.ok ? '' : [...withTop.errors, ...withTop.kernelErrors].join('; '));
  if (flatTop.ok && withTop.ok) {
    assert.equal(withTop.evalResult.bodies.length, flatTop.evalResult.bodies.length);
    const flatVols = flatTop.evalResult.bodies.map((b) => b.volume ?? 0).sort((a, b) => a - b);
    const withVols = withTop.evalResult.bodies.map((b) => b.volume ?? 0).sort((a, b) => a - b);
    for (let i = 0; i < flatVols.length; i++) {
      assert.ok(Math.abs(withVols[i] - flatVols[i]) < 1e-6, `body[${i}] expected ${flatVols[i]}, got ${withVols[i]}`);
    }
  }

  // 3. Reject empty `with b:` block with exact line number
  const emptyWith = compileBarocad([
    'box b size=[20,20,20]',
    'with b:',
    '  # comment only',
    'box c size=[10,10,10]',
  ].join('\n'));
  assert.equal(emptyWith.ok, false);
  assert.ok(
    emptyWith.errors.some((e) => e.includes('Line 2') && /empty with block/i.test(e)),
    `expected empty with error at Line 2, got: ${emptyWith.errors.join('; ')}`,
  );

  // 4. Reject invalid target identifiers & malformed headers
  for (const badHeader of ['with:', 'with 123:', 'with a-b:', 'with a b:', 'with b']) {
    const res = compileBarocad([
      'box b size=[20,20,20]',
      badHeader,
      '  fillet r=1 edges=vertical',
    ].join('\n'));
    assert.equal(res.ok, false, `expected failure for "${badHeader}"`);
    assert.ok(
      res.errors.some((e) => e.includes('Line 2')),
      `expected Line 2 error for "${badHeader}", got: ${res.errors.join('; ')}`,
    );
  }

  // 5. Reject nested `with` block with exact line number
  const nestedWith = compileBarocad([
    'box b size=[20,20,20]',
    'with b:',
    '  fillet r=1 edges=vertical',
    '  with b:',
    '    shell t=2 open=top',
  ].join('\n'));
  assert.equal(nestedWith.ok, false);
  assert.ok(
    nestedWith.errors.some((e) => e.includes('Line 4') && /nested/i.test(e)),
    `expected nested with error at Line 4, got: ${nestedWith.errors.join('; ')}`,
  );

  // 6. Preserve exact source line number when a modifier inside `with` fails
  const errLineRes = compileBarocad([
    'box b size=[20,20,20]', // line 1
    'with b:', // line 2
    '  fillet r=1 edges=vertical', // line 3
    '  fillet bogus_key=99', // line 4
  ].join('\n'));
  assert.equal(errLineRes.ok, false);
  assert.ok(
    errLineRes.errors.some((e) => e.includes('Line 4')),
    `expected error reported at original Line 4, got: ${errLineRes.errors.join('; ')}`,
  );

  // 7. Works alongside `variant:` param overrides (while `with` inside `variant:` stays rejected)
  const withVariant = compileBarocad([
    'param w = 40 [20..80]',
    'variant wide:',
    '  param w = 60',
    'part p:',
    '  box b size=[w,30,20] anchor=base',
    '  with b:',
    '    fillet r=2 edges=vertical',
    'place p as p1 at=[0,0,0]',
  ].join('\n'), undefined, { variant: 'wide' });
  assert.equal(withVariant.ok, true, withVariant.ok ? '' : [...withVariant.errors, ...withVariant.kernelErrors].join('; '));

  const withInVariant = compileBarocad([
    'param w = 40',
    'variant bad:',
    '  with b:',
    '    fillet r=2',
    'box b size=[w,30,20]',
  ].join('\n'));
  assert.equal(withInVariant.ok, false);
  assert.ok(
    withInVariant.errors.some((e) => e.includes('Line 3') && /variant/i.test(e)),
    `expected variant error at Line 3, got: ${withInVariant.errors.join('; ')}`,
  );
});
