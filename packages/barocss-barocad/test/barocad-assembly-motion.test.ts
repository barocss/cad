import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateDoc, exportStudioStep, partBreps } from '@barocss/cad-model/engine';
import { bodyKey, emptyDoc, prefixDoc } from '@barocss/cad-model/doc';
import { exportMjcf, exportUrdf, forwardKinematics, readRobot } from '@barocss/cad-model/robot';
import { exportUsd } from '@barocss/cad-model/robot/usd';
// @ts-expect-error shared .mjs test helper
import { verifyStepClosedShellManifold } from '../../barocss-cad/test/helpers/step-manifold-verifier.mjs';
import { partBrepsBarocadDocCached } from '../src/compiler/sliceEvalCache.ts';
import { measureEmittedTargetAabb } from '../src/compiler/placeTransforms.ts';
import { applyVariantOverrides, extractVariantBlocks, finalizeDecompiledVariants } from '../src/compiler/variantBuilder.ts';
import {
  BAROCAD_SYSTEM_PROMPT,
  analyzeBarocadAssemblyClearance,
  buildBarocadRobot,
  compileBarocad,
  decompileStudioDocToBarocad,
  verifyBarocadRoundTripFixedPoint,
  verifyBarocadScript,
} from '../src/index.ts';
import { BUGATTI_MULTI_PART } from './helpers/barocad-compiler-helpers.ts';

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
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000);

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

  const exactBudgetMs = process.env.CI ? 5000 : 1500;
  const clearanceLimitMs = process.env.CI ? 10000 : 3500;
  const t0 = performance.now();
  const clr = analyzeBarocadAssemblyClearance(comp, { maxDistanceMm: 0.2, maxExactBooleanMs: exactBudgetMs });
  const clearanceMs = performance.now() - t0;
  assert.ok(clearanceMs < clearanceLimitMs, `expected 43-body 18-turn helix clearanceMs < ${clearanceLimitMs} ms (was 12.5s-32.7s), got ${clearanceMs.toFixed(1)} ms`);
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

test('#6000: render: isolate resolves unique short body names, part prefixes, and disables ghosting with unknown_reference warning on 0-match/ambiguous', () => {
  const base = [
    'material housing_mat preset=aluminum_anodized_black',
    'material core_mat preset=brass_turned',
    'part asm_demo:',
    '  box shell_box size=[60, 40, 30] at=[0, 0, 15] material=housing_mat',
    '  shell shell_box t=3 open=none',
    '  cylinder core r=10 h=20 axis=z at=[0, 0, 15] material=core_mat',
  ].join('\n');

  // 1. Unique short suffix `isolate core` resolves to `asm_demo.core` with 0 warnings and survives round-trip
  const shortRes = compileBarocad(`render:\n  look studio-white\n  isolate core ghost_opacity=0.22\n${base}`);
  assert.equal(shortRes.ok, true, shortRes.ok ? '' : shortRes.errors.join('; '));
  if (shortRes.ok) {
    assert.deepEqual(shortRes.render?.isolate?.targets, ['asm_demo.core']);
    assert.equal(shortRes.render?.isolate?.ghostOpacity, 0.22);
    assert.equal(shortRes.warnings.length, 0);
    const meta = JSON.parse(shortRes.doc.render?.materials?.['barocad:isolate'] ?? '{}');
    assert.deepEqual(meta.targets, ['asm_demo.core']);
  }

  // 2. Part prefix `isolate asm_demo` matches cleanly with 0 warnings
  const prefixRes = compileBarocad(`render:\n  isolate asm_demo ghost_opacity=0.2\n${base}`);
  assert.equal(prefixRes.ok, true);
  if (prefixRes.ok) {
    assert.deepEqual(prefixRes.render?.isolate?.targets, ['asm_demo']);
    assert.equal(prefixRes.warnings.length, 0);
  }

  // 3. Unknown target disables ghosting (never ghosts whole scene) and emits unknown_reference warning with candidates
  const missRes = compileBarocad(`render:\n  isolate missing_body ghost_opacity=0.22\n${base}`);
  assert.equal(missRes.ok, true);
  if (missRes.ok) {
    assert.equal(missRes.render?.isolate, undefined, '0-match isolate must disable ghosting');
    assert.equal(missRes.doc.render?.materials?.['barocad:isolate'], undefined);
    assert.ok(missRes.warnings.some((w) => /missing_body/.test(w) && /asm_demo\.core/.test(w)));
    assert.equal(missRes.warningDiagnostics?.[0]?.kind, 'unknown_reference');
    assert.ok((missRes.warningDiagnostics?.[0]?.remediation?.candidates ?? []).includes('asm_demo.core'));
  }

  // 4. Ambiguous short name across two parts warns with qualified candidates and disables ghosting
  const ambigRes = compileBarocad([
    'render:',
    '  isolate core ghost_opacity=0.2',
    'part left_asm:',
    '  cylinder core r=8 h=16 at=[-20, 0, 8]',
    'part right_asm:',
    '  cylinder core r=8 h=16 at=[20, 0, 8]',
  ].join('\n'));
  assert.equal(ambigRes.ok, true);
  if (ambigRes.ok) {
    assert.equal(ambigRes.render?.isolate, undefined);
    assert.equal(ambigRes.warningDiagnostics?.[0]?.kind, 'unknown_reference');
    assert.match(ambigRes.warnings[0] ?? '', /ambiguous/i);
  }

  // 5. Tour step `isolate core` also resolves unique short body name
  const tourRes = compileBarocad([
    base,
    'tour inspect:',
    '  step "Core":',
    '    isolate core ghost_opacity=0.2',
  ].join('\n'));
  assert.equal(tourRes.ok, true, tourRes.ok ? '' : tourRes.errors.join('; '));
  if (tourRes.ok) {
    const iso = tourRes.tours?.[0]?.steps[0]?.isolate;
    assert.ok(iso && iso !== 'none');
    if (iso && iso !== 'none') assert.deepEqual(iso.targets, ['asm_demo.core']);
  }
});

test('#6045: tour step isolate accepts unique short body names, remaps body IDs on decompile round-trip, and lists candidates on unknown/ambiguous targets', () => {
  const baseTourSrc = (isoTarget: string) => [
    'material metal base="#cfd4da" metalness=0.92 roughness=0.22',
    'material brass base="#d4b260" metalness=0.96 roughness=0.18',
    'part demo:',
    '  box housing size=[60, 40, 24] at=[0, 0, 12] material=metal',
    '  fillet housing r=3 edges=all',
    '  cylinder knob r=10 h=10 at=[12, 0, 29] material=brass',
    'tour:',
    '  step "Overview":',
    '    camera iso',
    '  step "Top Control":',
    '    camera az=-60 el=45',
    `    isolate ${isoTarget}`,
  ].join('\n');

  // 1. Full ID (demo.knob), unique short name (knob), and part prefix (demo) all compile and round-trip losslessly
  for (const tgt of ['demo.knob', 'knob', 'demo'] as const) {
    const src = baseTourSrc(tgt);
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#6045 isolate ${tgt} failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6045 isolate ${tgt} rtErr=${v.roundTripVolRelErr}`);
  }

  // 2. Multi-instance placed parts preserve qualified instance.body targets across round-trip
  const instTourSrc = [
    'part unit:',
    '  cylinder knob r=8 h=10 at=[0, 0, 5]',
    'place unit as left_u at=[-25, 0, 0]',
    'place unit as right_u at=[25, 0, 0]',
    'tour:',
    '  step "Left":',
    '    camera iso',
    '    isolate left_u.knob',
  ].join('\n');
  const vInst = verifyBarocadScript(instTourSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vInst.ok, true, `#6045 multi-instance tour failed: ${vInst.errors.join('; ')}`);
  assert.ok((vInst.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 3. Ambiguous short name and unknown target fail clearly with candidate lists
  const ambig = compileBarocad(instTourSrc.replace('isolate left_u.knob', 'isolate knob'));
  assert.equal(ambig.ok, false);
  if (!ambig.ok) assert.match(ambig.errors.join('; '), /ambiguous.*candidates:.*left_u\.knob.*right_u\.knob/i);

  const missing = compileBarocad(baseTourSrc('bogus'));
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.match(missing.errors.join('; '), /Unknown isolate target "bogus".*candidates:.*demo\.knob/i);
});

test('#5932: coplanar_overlap merges 32-facet custom/cylindrical rings (origin and off-origin) while preserving distinct planar overlaps', async () => {
  const { formatCoplanarOverlapWarning } = await import('../src/coplanarOverlap.js');
  const { classifyBarocadWarning } = await import('../src/index.js');

  // 1. Origin-centered overlapping 32-sided polygonal bores: 32 custom facets merge into 1 entry (facetCount=32)
  const origin32 = compileBarocad([
    'sketch s1 on xy:',
    '  rect w=24 h=24',
    '  hole ngon sides=32 r=6.2',
    'extrude a from s1 depth=8',
    'sketch s2 on xy:',
    '  rect w=20 h=28',
    '  hole ngon sides=32 r=6.2',
    'extrude b from s2 depth=8',
  ].join('\n'));
  assert.equal(origin32.ok, true);
  if (origin32.ok) {
    const clr = analyzeBarocadAssemblyClearance(origin32);
    const custom = (clr.coplanarOverlaps ?? []).filter((o) => o.plane.axis === 'custom');
    const planarZ = (clr.coplanarOverlaps ?? []).filter((o) => o.plane.axis === 'z');
    assert.equal(planarZ.length, 2, 'top & bottom planar overlaps must stay distinct');
    assert.equal(custom.length, 1, `32 custom facets must collapse to 1 entry, got ${custom.length}`);
    assert.equal(custom[0].facetCount, 32);
    assert.ok(custom[0].areaMm2 > 300 && custom[0].areaMm2 < 320, `summed area=${custom[0].areaMm2}`);
    const warnStr = formatCoplanarOverlapWarning(custom[0]);
    assert.match(warnStr, /, 32 facets\)\.$/);
    const diag = classifyBarocadWarning(warnStr);
    assert.equal(diag.kind, 'coplanar_overlap');
    assert.ok(Math.abs((diag.coplanarOverlap?.areaMm2 ?? 0) - custom[0].areaMm2) < 0.02);
  }

  // 2. Off-origin overlapping 32-sided polygonal bores at [25, -18, 0] ALSO collapse into 1 concentric ring entry
  const offOrigin32 = compileBarocad([
    'sketch s1 on xy:',
    '  rect w=24 h=24 cx=25 cy=-18',
    '  hole ngon sides=32 r=6.2 cx=25 cy=-18',
    'extrude a from s1 depth=8',
    'sketch s2 on xy:',
    '  rect w=20 h=28 cx=25 cy=-18',
    '  hole ngon sides=32 r=6.2 cx=25 cy=-18',
    'extrude b from s2 depth=8',
  ].join('\n'));
  assert.equal(offOrigin32.ok, true);
  if (offOrigin32.ok) {
    const clr = analyzeBarocadAssemblyClearance(offOrigin32);
    const custom = (clr.coplanarOverlaps ?? []).filter((o) => o.plane.axis === 'custom');
    assert.equal(custom.length, 1, `off-origin 32 facets must collapse to 1 ring entry, got ${custom.length}`);
    assert.equal(custom[0].facetCount, 32);
    assert.ok(Math.abs(custom[0].plane.offset + 6.170145) < 0.05, `expected signed bore radius ~-6.17, got ${custom[0].plane.offset}`);
  }

  // 3. Exact #5932 cylindrical hole repro has 0 custom facet spam (only z=94 and z=102 planar faces)
  const cylRepro = compileBarocad([
    'box bridge size=[18,24,8] at=[0,0,98]',
    'cylinder bridge_boss r=11 h=8 at=[0,0,98]',
    'hole bridge d=12.4 axis=z at=[0,0,98] through=true',
    'hole bridge_boss d=12.4 axis=z at=[0,0,98] through=true',
  ].join('\n'));
  assert.equal(cylRepro.ok, true);
  if (cylRepro.ok) {
    const clr = analyzeBarocadAssemblyClearance(cylRepro);
    assert.equal((clr.coplanarOverlaps ?? []).filter((o) => o.plane.axis === 'custom').length, 0);
    assert.equal((clr.coplanarOverlaps ?? []).length, 2);
  }

  // 4. Two distinct parallel oblique flat planes remain 2 separate entries (no facetCount)
  const tiltedBoxes = compileBarocad([
    'box a size=[20, 20, 10] rot=[0, 30, 0]',
    'box b size=[20, 14, 10] rot=[0, 30, 0] at=[0, 2, 0]',
  ].join('\n'));
  assert.equal(tiltedBoxes.ok, true);
  if (tiltedBoxes.ok) {
    const clr = analyzeBarocadAssemblyClearance(tiltedBoxes);
    const custom = (clr.coplanarOverlaps ?? []).filter((o) => o.plane.axis === 'custom');
    assert.ok(custom.length >= 2, `distinct parallel tilted planes must stay separate, got ${custom.length}`);
    for (const c of custom) assert.equal(c.facetCount, undefined);
  }

  // 5. Critic R1 regression: two identical rotated cubes (6 mutually orthogonal/opposing faces all at +10 mm)
  // MUST keep all 6 flat faces distinct (400 mm^2 each, facetCount === undefined) — zero false cylindrical merging
  const rotatedCubes = compileBarocad([
    'box a size=[20, 20, 20] rot=[25, 35, 40]',
    'box b size=[20, 20, 20] rot=[25, 35, 40]',
  ].join('\n'));
  assert.equal(rotatedCubes.ok, true);
  if (rotatedCubes.ok) {
    const clr = analyzeBarocadAssemblyClearance(rotatedCubes);
    const custom = (clr.coplanarOverlaps ?? []).filter((o) => o.plane.axis === 'custom');
    assert.equal(custom.length, 6, `6 orthogonal faces of rotated cubes must stay separate, got ${custom.length}`);
    for (const c of custom) {
      assert.equal(c.facetCount, undefined);
      assert.ok(Math.abs(c.areaMm2 - 400) < 0.1, `expected 400 mm^2 per cube face, got ${c.areaMm2}`);
    }
  }

  // 6. Dual off-origin 32-sided holes on the same body pair collapse cleanly into exactly 2 entries (32 facets each)
  const dualHoles = compileBarocad([
    'sketch s1 on xy:',
    '  rect w=60 h=24',
    '  hole ngon sides=32 r=6.2 cx=-15 cy=0',
    '  hole ngon sides=32 r=6.2 cx=15 cy=0',
    'extrude a from s1 depth=8',
    'sketch s2 on xy:',
    '  rect w=56 h=28',
    '  hole ngon sides=32 r=6.2 cx=-15 cy=0',
    '  hole ngon sides=32 r=6.2 cx=15 cy=0',
    'extrude b from s2 depth=8',
  ].join('\n'));
  assert.equal(dualHoles.ok, true);
  if (dualHoles.ok) {
    const clr = analyzeBarocadAssemblyClearance(dualHoles);
    const custom = (clr.coplanarOverlaps ?? []).filter((o) => o.plane.axis === 'custom');
    assert.equal(custom.length, 2, `2 off-origin 32-facet holes must merge into 2 entries, got ${custom.length}`);
    for (const c of custom) assert.equal(c.facetCount, 32);
  }
});

test('#5908: AssemblyClearanceReport separates touchingCount/touchingPairs, volumetricInterferenceCount, and unresolvedInterferenceCount', () => {
  // 1. Exact #5908 repro: two boxes touching flush at z=10
  const touchRes = compileBarocad([
    'part base:',
    '  box b1 size=[40, 40, 10] at=[0, 0, 5]',
    'part top:',
    '  box b2 size=[20, 20, 10] at=[0, 0, 15]',
  ].join('\n'));
  assert.equal(touchRes.ok, true);
  if (touchRes.ok) {
    const clr = analyzeBarocadAssemblyClearance(touchRes);
    assert.equal(clr.overlappingPairs.length, 0);
    assert.equal(clr.volumetricInterferenceCount, 0);
    assert.equal(clr.unresolvedInterferenceCount, 0);
    assert.equal(clr.touchingCount, 1);
    assert.equal(clr.touchingPairs.length, 1);
    assert.equal(clr.touchingPairs[0].status, 'touching');
    assert.equal(clr.minClearanceMm, 0);
  }

  // 2. Real volumetric overlap: volumetricInterferenceCount=1, unresolvedInterferenceCount=0, touchingCount=0
  const overlapRes = compileBarocad([
    'box a size=[20, 20, 20] at=[0, 0, 10]',
    'box b size=[20, 20, 20] at=[10, 0, 10]',
  ].join('\n'));
  assert.equal(overlapRes.ok, true);
  if (overlapRes.ok) {
    const clr = analyzeBarocadAssemblyClearance(overlapRes);
    assert.equal(clr.overlappingPairs.length, 1);
    assert.equal(clr.volumetricInterferenceCount, 1);
    assert.equal(clr.unresolvedInterferenceCount, 0);
    assert.equal(clr.touchingCount, 0);
    assert.equal(clr.touchingPairs.length, 0);
  }

  // 3. Budget-exceeded unresolved overlap: unresolvedInterferenceCount >= 1
  const budgetRes = compileBarocad([
    'box a size=[20, 20, 20] at=[0, 0, 10]',
    'box b size=[20, 20, 20] at=[10, 0, 10]',
    'box c size=[20, 20, 20] at=[15, 0, 10]',
  ].join('\n'));
  assert.equal(budgetRes.ok, true);
  if (budgetRes.ok) {
    const clr = analyzeBarocadAssemblyClearance(budgetRes, { maxExactBooleanMs: 0.0001 });
    assert.ok(clr.overlappingPairs.length >= 2);
    assert.ok(clr.unresolvedInterferenceCount >= 1, `expected unresolvedInterferenceCount >= 1, got ${clr.unresolvedInterferenceCount}`);
    assert.equal(clr.volumetricInterferenceCount + clr.unresolvedInterferenceCount, clr.overlappingPairs.length);
  }
});

test('#6146: non-contacting coaxial hollow curved pipes (0.08 mm clearance) certify 0.000 mm^3 clear without deferred budget warnings while penetrating and wall-embedded cases still report interference', () => {
  // 1. Exact 10-line #6146 repro (inner bore 4.68 mm vs inner liner outer 4.60 mm = 0.08 mm clearance)
  const exact6146 = [
    'material blk base="#1B1D21" metalness=0.25 roughness=0.42',
    'material ss base="#DCE0E6" metalness=0.94 roughness=0.18',
    'pipe sp_out path=[[-62.8,0,66.6],[-77.3,0,71.1],[-90.8,0,87.1],[-95.9,0,120.0],[-105.0,0,159.9],[-127.3,0,180.2],[-136.5,0,182.0]] r=5.43 wall=0.75 smooth=true material=blk',
    'split sp_out normal=[-0.1215, 0, 0.9926] at=195.8 keep=negative as sp_out_cut',
    'pipe sp_in path=[[-64.0,0,66.8],[-77.3,0,71.1],[-90.8,0,87.1],[-95.9,0,120.0],[-105.0,0,159.9],[-127.3,0,180.2],[-136.5,0,182.0]] r=4.60 wall=0.68 smooth=true material=ss',
    'split sp_in normal=[-0.1215, 0, 0.9926] at=195.75 keep=negative as sp_in_cut',
  ].join('\n');
  const cExact = compileBarocad(exact6146);
  assert.equal(cExact.ok, true);
  if (cExact.ok) {
    for (const opts of [{ maxDistanceMm: 2.0 }, { maxDistanceMm: 2.0, pairBudgetMs: 10 }, { maxDistanceMm: 2.0, maxExactBooleanMs: 10 }]) {
      const clr = analyzeBarocadAssemblyClearance(cExact, opts);
      assert.equal(clr.hasInterference, false);
      assert.equal(clr.overlappingPairs.length, 0);
      assert.equal(clr.unresolvedInterferenceCount, 0);
      assert.equal(clr.exactVolumeDeferredCount ?? 0, 0);
      assert.equal(clr.warnings?.length ?? 0, 0);
    }
  }

  // 2. High-face-count 9-waypoint coaxial curved pipes (67x67 = 4489 > 4096 face-pair cap, 0.08 mm uniform clearance)
  const longCoaxial = [
    'pipe sp_out path=[[-62.8,0,66.6],[-70,0,68],[-77.3,0,71.1],[-85,0,79],[-90.8,0,87.1],[-95.9,0,120.0],[-105.0,0,159.9],[-127.3,0,180.2],[-136.5,0,182.0]] r=5.43 wall=0.75 smooth=true',
    'split sp_out normal=[-0.1215, 0, 0.9926] at=195.8 keep=negative as sp_out_cut',
    'pipe sp_in path=[[-62.8,0,66.6],[-70,0,68],[-77.3,0,71.1],[-85,0,79],[-90.8,0,87.1],[-95.9,0,120.0],[-105.0,0,159.9],[-127.3,0,180.2],[-136.5,0,182.0]] r=4.60 wall=0.68 smooth=true',
    'split sp_in normal=[-0.1215, 0, 0.9926] at=195.75 keep=negative as sp_in_cut',
  ].join('\n');
  const cLong = compileBarocad(longCoaxial);
  assert.equal(cLong.ok, true);
  if (cLong.ok) {
    const clr = analyzeBarocadAssemblyClearance(cLong, { maxDistanceMm: 2.0 });
    assert.equal(clr.hasInterference, false);
    assert.equal(clr.unresolvedInterferenceCount, 0);
    assert.equal(clr.exactVolumeDeferredCount ?? 0, 0);
    assert.equal(clr.warnings?.length ?? 0, 0);
    assert.ok(clr.minClearanceMm !== null && clr.minClearanceMm > 0.04 && clr.minClearanceMm < 0.09);
  }

  // 3. Adversarial counter-check: r_in = 4.72 (0.04 mm radial penetration into 4.68 mm inner wall) MUST detect interference
  const cPen = compileBarocad(exact6146.replace('r=4.60', 'r=4.72'));
  assert.equal(cPen.ok, true);
  if (cPen.ok) {
    const clr = analyzeBarocadAssemblyClearance(cPen, { maxDistanceMm: 2.0 });
    assert.equal(clr.hasInterference, true);
    assert.equal(clr.overlappingPairs.length, 1);
    assert.ok(clr.totalInterferenceVolumeMm3 > 100, `expected > 100 mm^3 overlap, got ${clr.totalInterferenceVolumeMm3}`);
  }
  const cLongPen = compileBarocad(longCoaxial.replace('r=4.60', 'r=4.72'));
  assert.equal(cLongPen.ok, true);
  if (cLongPen.ok) {
    const clr = analyzeBarocadAssemblyClearance(cLongPen, { maxDistanceMm: 2.0 });
    assert.equal(clr.hasInterference, true, 'high-face penetrating coaxial pipe must never be falsely cleared');
  }

  // 4. Adversarial counter-check: solid pellet inside solid wall vs floating inside hollow bore
  const wallPellet = compileBarocad([
    'pipe sp_out path=[[-62.8,0,66.6],[-70,0,68],[-77.3,0,71.1],[-85,0,79],[-90.8,0,87.1],[-95.9,0,120.0],[-105.0,0,159.9],[-127.3,0,180.2],[-136.5,0,182.0]] r=5.43 wall=0.75 smooth=true',
    'split sp_out normal=[-0.1215, 0, 0.9926] at=195.8 keep=negative as sp_out_cut',
    'sphere pellet r=0.18 at=[-95.9, 5.055, 120.0]',
  ].join('\n'));
  assert.equal(wallPellet.ok, true);
  if (wallPellet.ok) {
    const clr = analyzeBarocadAssemblyClearance(wallPellet, { maxDistanceMm: 2.0 });
    assert.equal(clr.hasInterference, true, 'pellet inside solid pipe wall must report interference');
    const exactSphereVol = (4 / 3) * Math.PI * 0.18 ** 3;
    assert.ok(Math.abs(clr.totalInterferenceVolumeMm3 - exactSphereVol) / exactSphereVol < 1e-3);
  }
  const borePellet = compileBarocad([
    'pipe sp_out path=[[-62.8,0,66.6],[-70,0,68],[-77.3,0,71.1],[-85,0,79],[-90.8,0,87.1],[-95.9,0,120.0],[-105.0,0,159.9],[-127.3,0,180.2],[-136.5,0,182.0]] r=5.43 wall=0.75 smooth=true',
    'split sp_out normal=[-0.1215, 0, 0.9926] at=195.8 keep=negative as sp_out_cut',
    'sphere pellet r=1.0 at=[-95.9, 0, 120.0]',
  ].join('\n'));
  assert.equal(borePellet.ok, true);
  if (borePellet.ok) {
    const clr = analyzeBarocadAssemblyClearance(borePellet, { maxDistanceMm: 5.0 });
    assert.equal(clr.hasInterference, false, 'pellet floating inside hollow bore must certify clear');
    assert.equal(clr.unresolvedInterferenceCount, 0);
    assert.ok(clr.minClearanceMm !== null && clr.minClearanceMm > 3.0 && clr.minClearanceMm < 4.0);
  }
});

test('#6179: non-contacting (0.65 mm gap) nested C-shape smooth NURBS loft shells certify clear without deferred_budget false positives', () => {
  const buildArcCShell = (prefix: string, rIn0: number, rOut0: number): string => {
    const stations = [-60, -30, 0, 30, 60];
    const scales = [1.0, 1.12, 1.2, 1.12, 1.0];
    const lines: string[] = [];
    const names: string[] = [];
    for (let k = 0; k < stations.length; k++) {
      const n = `${prefix}_a${k}`;
      names.push(n);
      const ri = +(rIn0 * scales[k]).toFixed(4);
      const ro = +(rOut0 * scales[k]).toFixed(4);
      lines.push(`  sketch ${n} on yz at=[${stations[k]}, 0, 0]:`);
      lines.push(`    move [${ro}, 0]`);
      lines.push(`    arc to=[-${ro}, 0] via=[0, ${ro}]`);
      lines.push(`    line [-${ri}, 0]`);
      lines.push(`    arc to=[${ri}, 0] via=[0, ${ri}]`);
      lines.push(`    close`);
    }
    lines.push(`  loft ${prefix}_body from [${names.join(', ')}] smooth=true`);
    return lines.join('\n');
  };

  // Large-radius curved C-shells (R=80..96 mm) with exact 0.65 mm radial clearance everywhere
  const srcArc = `part chassis:\n${buildArcCShell('ch', 80.0, 84.0)}\npart carbon_shell:\n${buildArcCShell('cb', 75.0, 79.35)}`;
  const cArc = compileBarocad(srcArc);
  assert.equal(cArc.ok, true, cArc.ok ? '' : cArc.errors.join('; '));
  if (cArc.ok) {
    for (const opts of [{ maxDistanceMm: 2.0 }, { maxDistanceMm: 2.0, pairBudgetMs: 1 }]) {
      const clr = analyzeBarocadAssemblyClearance(cArc, opts);
      assert.equal(clr.hasInterference, false, `false overlap: ${JSON.stringify(clr.overlappingPairs)}`);
      assert.equal(clr.overlappingPairs.length, 0);
      assert.equal(clr.exactVolumeDeferredCount ?? 0, 0);
      assert.ok(
        clr.minClearanceMm !== null && clr.minClearanceMm > 0.55 && clr.minClearanceMm < 0.75,
        `expected ~0.65 mm clearance, got ${clr.minClearanceMm}`,
      );
    }
  }

  // Adversarial penetrating C-shell (rOut0 = 80.5 > rIn0 = 80.0) MUST still report real interference
  const srcPen = `part chassis:\n${buildArcCShell('ch', 80.0, 84.0)}\npart carbon_shell:\n${buildArcCShell('cb', 75.0, 80.5)}`;
  const cPen = compileBarocad(srcPen);
  assert.equal(cPen.ok, true);
  if (cPen.ok) {
    const clrPen = analyzeBarocadAssemblyClearance(cPen, { maxDistanceMm: 2.0 });
    assert.equal(clrPen.hasInterference, true, 'overlapping nested C-shells must still report interference');
    assert.equal(clrPen.overlappingPairs.length, 1);
  }
});

test('#6215: compound 3-axis Euler rot + mirror=yz with panel_socket & knurled control_knob round-trips with rtErr < 1e-8 and byte-identical double RT', () => {
  // 1. Pre-mirror seed coords (+66.8) with mirror=yz mirror_keep=false place left_hw cleanly at X=-66.8 (0 interference)
  const srcPreMirror = [
    'part earcup_hw:',
    '  panel_socket jack od=10.4 body_d=7.6 bore_d=3.8 flange_h=1.6 body_h=3.0 axis=z rot=[180, 0, 0]',
    '  control_knob piv od=11.6 h=4.5 style=knurled bore=0 pointer=false axis=y at=[11.5, -53.4, 2.5]',
    'place earcup_hw as right_hw at=[66.8, -0.5, 60.4] rot=[-5.40, 13.40, -21.20]',
    'place earcup_hw as left_hw at=[66.8, -0.5, 60.4] rot=[-5.40, 13.40, -21.20] mirror=yz mirror_keep=false',
  ].join('\n');

  const c1 = compileBarocad(srcPreMirror);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
  if (c1.ok) {
    const clr = analyzeBarocadAssemblyClearance(c1);
    assert.equal(clr.hasInterference, false, `expected 0 interference with pre-mirror seed, got ${JSON.stringify(clr.overlappingPairs)}`);
    assert.equal(clr.overlappingPairs.length, 0);
  }

  const ver = verifyBarocadScript(srcPreMirror, { strictBrep: true, checkRoundTrip: true });
  assert.equal(ver.ok, true, ver.errors.join('; '));
  assert.ok(
    ver.roundTripVolRelErr !== null && ver.roundTripVolRelErr < 1e-8,
    `expected roundTripVolRelErr < 1e-8, got ${ver.roundTripVolRelErr}`,
  );

  const rt = verifyBarocadRoundTripFixedPoint(srcPreMirror, {
    strictBrep: true,
    maxVolumeRelErr: 1e-8,
    maxAabbDiffMm: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(rt.ok, true, rt.errors.join('; '));
  assert.ok(rt.volRelErr < 1e-8, `volRelErr=${rt.volRelErr}`);
  assert.ok(rt.maxAabbDiffMm < 1e-6, `maxAabbDiffMm=${rt.maxAabbDiffMm}`);
  assert.equal(rt.exactTextFixedPoint, true, 'double round-trip must be byte-identical');

  // 2. Irrational composed 3-axis Euler angles (axis=x + non-trivial local rot + compound place rot + mirror=yz)
  // even when decompiled from a JSON-serialized StudioDoc (no WeakMap instance cache) stay < 1e-8 volRelErr!
  const srcComposed = [
    'part earcup_hw:',
    '  panel_socket jack od=10.4 body_d=7.6 bore_d=3.8 flange_h=1.6 body_h=3.0 axis=x rot=[12.3, -4.5, 7.8]',
    '  control_knob piv od=11.6 h=4.5 style=knurled bore=0 pointer=false axis=x rot=[15.7, -8.3, 22.1] at=[11.5, -53.4, 2.5]',
    'place earcup_hw as right_hw at=[66.8, -0.5, 60.4] rot=[-5.40, 13.40, -21.20]',
    'place earcup_hw as left_hw at=[66.8, -0.5, 60.4] rot=[-5.40, 13.40, -21.20] mirror=yz mirror_keep=false',
  ].join('\n');
  const cComp = compileBarocad(srcComposed);
  assert.equal(cComp.ok, true, cComp.ok ? '' : cComp.errors.join('; '));
  if (cComp.ok && cComp.evalResult?.ok) {
    const flatDec1 = decompileStudioDocToBarocad(JSON.parse(JSON.stringify(cComp.doc)));
    const cFlat = compileBarocad(flatDec1);
    assert.equal(cFlat.ok, true, cFlat.ok ? '' : cFlat.errors.join('; '));
    if (cFlat.ok && cFlat.evalResult?.ok) {
      assert.equal(cFlat.evalResult.bodies.length, cComp.evalResult.bodies.length);
      for (let i = 0; i < cComp.evalResult.bodies.length; i++) {
        const b1 = cComp.evalResult.bodies[i];
        const b2 = cFlat.evalResult.bodies[i];
        const relErr = Math.abs((b1.volume ?? 0) - (b2.volume ?? 0)) / Math.max(1e-9, b1.volume ?? 0);
        assert.ok(relErr < 1e-8, `flat JSON RT body ${i} volRelErr=${relErr} >= 1e-8`);
      }
      const flatDec2 = decompileStudioDocToBarocad(JSON.parse(JSON.stringify(cFlat.doc)));
      // Every emitted rot=[...] angle vector is preserved bit-for-bit across flat JSON decompile passes.
      const rots1 = flatDec1.match(/rot=\[[^\]]+\]/g);
      const rots2 = flatDec2.match(/rot=\[[^\]]+\]/g);
      assert.deepEqual(rots2, rots1, 'compound 3-axis Euler angles must be bit-identical on flat JSON double RT');
      const cFlat2 = compileBarocad(flatDec2);
      assert.equal(cFlat2.ok, true);
      if (cFlat2.ok) {
        const flatDec3 = decompileStudioDocToBarocad(JSON.parse(JSON.stringify(cFlat2.doc)));
        assert.equal(flatDec3, flatDec2, 'flat JSON fixed-point decompile must be byte-identical');
      }
    }
  }
});

test('#6222: analyzeBarocadAssemblyClearance resolves exact analytic concentric/eccentric/tilted/saddle cylindrical clearance without chordal sagitta under-reporting', () => {
  const runCase = (
    label: string,
    src: string,
    opts?: Parameters<typeof analyzeBarocadAssemblyClearance>[1],
  ) => {
    const comp = compileBarocad(src);
    assert.equal(comp.ok, true, `#6222 [${label}] compile failed: ${comp.ok ? '' : comp.errors.join('; ')}`);
    if (!comp.ok) throw new Error('unreachable');
    const rep = analyzeBarocadAssemblyClearance(comp, opts);
    assert.equal(rep.pairs.length, 1, `#6222 [${label}] expected 1 pair, got ${rep.pairs.length}`);
    return rep.pairs[0];
  };

  // 1. Exact #6222 minimal repro (z=16 gear bore R=5.0 vs pin r=4.85 -> true 0.150000 mm, previously 0.053926 mm)
  const repro6222 = [
    'param z = 16 [10..32]',
    'param mod = 2 [1..4]',
    'param h = 10 [6..20]',
    'param bore_d = 10 [6..16]',
    'gear g1 teeth=z module=mod h=h bore=bore_d at=[0, 0, h/2]',
    'cylinder pin r=bore_d/2 - 0.15 h=h+6 axis=z anchor=center at=[0, 0, h/2]',
    'mate m_rev revolute g1 pin axis=z at=[0, 0, h/2]',
  ].join('\n');
  for (const [label, opts] of [
    ['z16_default', undefined],
    ['z16_maxDist2', { maxDistanceMm: 2.0 }],
  ] as const) {
    const p = runCase(label, repro6222, opts);
    assert.equal(p.status, 'tight', `${label}: ${JSON.stringify(p)}`);
    assert.equal(p.interferenceVolumeMm3, 0);
    assert.ok(Math.abs(p.minClearanceMm - 0.15) <= 1e-6, `${label}: got ${p.minClearanceMm}, expected 0.15`);
  }

  // 2. High-tooth gear z=24 (> 120 faces -> coarse segs=2 8-gon) at 0.15 mm and ultra-tight 0.02 mm clearance
  const pZ24 = runCase('z24_0.15', repro6222.replace('param z = 16 [10..32]', 'param z = 24 [10..32]'));
  assert.equal(pZ24.status, 'tight');
  assert.ok(Math.abs(pZ24.minClearanceMm - 0.15) <= 1e-6, `z24 0.15 got ${pZ24.minClearanceMm}`);

  const pZ24Tight = runCase(
    'z24_0.02',
    'gear g1 teeth=24 module=2 h=10 bore=10 at=[0, 0, 5]\ncylinder pin r=4.98 h=16 axis=z anchor=center at=[0, 0, 5]',
  );
  assert.equal(pZ24Tight.status, 'tight');
  assert.equal(pZ24Tight.interferenceVolumeMm3, 0);
  assert.ok(Math.abs(pZ24Tight.minClearanceMm - 0.02) <= 1e-6, `z24 0.02 got ${pZ24Tight.minClearanceMm}`);

  // 3. Eccentric shaft (axis-aligned dx=0.05 and oblique (0.03, 0.04) -> radial gap 0.100000 mm)
  for (const [label, at] of [
    ['eccentric_x', '[0.05, 0, 5]'],
    ['eccentric_oblique', '[0.03, 0.04, 5]'],
  ] as const) {
    const p = runCase(label, `gear g1 teeth=16 module=2 h=10 bore=10 at=[0, 0, 5]\ncylinder pin r=4.85 h=16 axis=z anchor=center at=${at}`);
    assert.equal(p.status, 'tight');
    assert.ok(Math.abs(p.minClearanceMm - 0.10) <= 1e-6, `${label}: got ${p.minClearanceMm}`);
  }

  // 4. Interfering shafts (concentric r=5.05 -> exact annular overlap volume; eccentric dx=0.20 -> interference)
  const pInter = runCase(
    'interfering_r5.05',
    'gear g1 teeth=16 module=2 h=10 bore=10 at=[0, 0, 5]\ncylinder pin r=5.05 h=16 axis=z anchor=center at=[0, 0, 5]',
  );
  assert.equal(pInter.status, 'interference');
  assert.equal(pInter.minClearanceMm, 0);
  const expectedInterVol = Math.PI * (5.05 * 5.05 - 5.0 * 5.0) * 10;
  assert.ok(Math.abs(pInter.interferenceVolumeMm3 - expectedInterVol) / expectedInterVol <= 1e-3, `vol=${pInter.interferenceVolumeMm3} vs ${expectedInterVol}`);

  const pEccInter = runCase(
    'eccentric_interfering',
    'gear g1 teeth=16 module=2 h=10 bore=10 at=[0, 0, 5]\ncylinder pin r=4.85 h=16 axis=z anchor=center at=[0.20, 0, 5]',
  );
  assert.equal(pEccInter.status, 'interference');
  assert.equal(pEccInter.minClearanceMm, 0);
  assert.ok(pEccInter.interferenceVolumeMm3 > 1.0);

  // 5. Flush-end coaxial pin (same Z=[0,10] as gear) -> exact 0.150000 mm (no flush end-cap chord sagitta)
  const pFlush = runCase(
    'flush_end_pin',
    'gear g1 teeth=16 module=2 h=10 bore=10 at=[0, 0, 5]\ncylinder pin r=4.85 h=10 axis=z anchor=center at=[0, 0, 5]',
  );
  assert.equal(pFlush.status, 'tight');
  assert.ok(Math.abs(pFlush.minClearanceMm - 0.15) <= 1e-6, `flush got ${pFlush.minClearanceMm}`);

  // 6. Axially non-overlapping shafts: narrow pin reports true 3D hypot(0.15, 2.0), wide pin reports planar cap dz=2.0
  const pAxialNarrow = runCase(
    'axial_sep_narrow',
    'gear g1 teeth=16 module=2 h=10 bore=10 at=[0, 0, 5]\ncylinder pin r=4.85 h=10 axis=z anchor=center at=[0, 0, 17]',
  );
  assert.equal(pAxialNarrow.status, 'clear');
  assert.ok(Math.abs(pAxialNarrow.minClearanceMm - Math.hypot(0.15, 2.0)) <= 1e-5, `axial narrow got ${pAxialNarrow.minClearanceMm}`);

  const pAxialWide = runCase(
    'axial_sep_wide',
    'gear g1 teeth=16 module=2 h=10 bore=10 at=[0, 0, 5]\ncylinder pin r=8 h=10 axis=z anchor=center at=[0, 0, 17]',
  );
  assert.equal(pAxialWide.status, 'clear');
  assert.ok(Math.abs(pAxialWide.minClearanceMm - 2.0) <= 1e-5, `axial wide got ${pAxialWide.minClearanceMm}`);

  // 7. Tilted coaxial axis (exact 0.150000 mm) vs non-parallel tilted pin (must NOT take coaxial shortcut)
  const pTiltedCoax = runCase(
    'tilted_coaxial',
    'gear g1 teeth=16 module=2 h=10 bore=10 at=[0, 0, 5] rot=[25, -15, 0]\ncylinder pin r=4.85 h=16 axis=z anchor=center at=[0, 0, 5] rot=[25, -15, 0]',
  );
  assert.equal(pTiltedCoax.status, 'tight');
  assert.ok(Math.abs(pTiltedCoax.minClearanceMm - 0.15) <= 1e-6, `tilted coaxial got ${pTiltedCoax.minClearanceMm}`);

  const pNonParallel = runCase(
    'non_parallel_tilted_pin',
    'gear g1 teeth=16 module=2 h=10 bore=10 at=[0, 0, 5]\ncylinder pin r=4.0 h=10 axis=z anchor=center at=[0, 0, 5] rot=[5, 0, 0]',
  );
  assert.equal(pNonParallel.status, 'tight');
  assert.ok(pNonParallel.minClearanceMm > 0.35 && pNonParallel.minClearanceMm < 0.65, `non-parallel got ${pNonParallel.minClearanceMm}`);

  // 8. cylinder + arc_collar saddle controls (180° and rotated 90° at host_r=20, gap=0.18 -> exact 0.180000 mm)
  const pCollar180 = runCase(
    'arc_collar_180',
    [
      'cylinder host r=20 h=30 axis=z anchor=center at=[0, 0, 15]',
      'sketch sk_collar on xy at=[0, 0, 10]:',
      '  move [20.18, 0]',
      '  arc to=[-20.18, 0] r=20.18 cw=false',
      '  line [-25, 0]',
      '  arc to=[25, 0] r=25 cw=true',
      '  close',
      'extrude collar from sk_collar depth=10',
    ].join('\n'),
  );
  assert.equal(pCollar180.status, 'tight');
  assert.ok(Math.abs(pCollar180.minClearanceMm - 0.18) <= 1e-6, `collar180 got ${pCollar180.minClearanceMm}`);

  const pCollar90 = runCase(
    'arc_collar_90_rot37',
    [
      'cylinder host r=20 h=30 axis=z anchor=center at=[0, 0, 15]',
      'sketch sk_collar on xy at=[0, 0, 10] rot=[0, 0, 37]:',
      '  move [20.18, 0]',
      '  arc to=[0, 20.18] r=20.18 cw=false',
      '  line [0, 25]',
      '  arc to=[25, 0] r=25 cw=true',
      '  close',
      'extrude collar from sk_collar depth=10',
    ].join('\n'),
  );
  assert.equal(pCollar90.status, 'tight');
  assert.ok(Math.abs(pCollar90.minClearanceMm - 0.18) <= 1e-6, `collar90 got ${pCollar90.minClearanceMm}`);

  // 9. Keyway tab protruding into bore (x=4.92 vs pin r=4.85 -> real 0.070 mm must win over 0.150 mm bore)
  const pKeyway = runCase(
    'bore_with_closer_keyway',
    [
      'cylinder hub r=12 h=10 axis=z anchor=center at=[0, 0, 5]',
      'cylinder bore_c r=5 h=14 axis=z anchor=center at=[0, 0, 5]',
      'subtract hub bore_c as sleeve',
      'box tab size=[2, 2, 10] at=[5.92, 0, 5]',
      'union sleeve tab as keyed_hub',
      'cylinder pin r=4.85 h=16 axis=z anchor=center at=[0, 0, 5]',
    ].join('\n'),
  );
  assert.equal(pKeyway.status, 'tight');
  assert.ok(Math.abs(pKeyway.minClearanceMm - 0.07) <= 1e-4, `keyway got ${pKeyway.minClearanceMm}`);

  // 10. Laterally separated gear + pin (at=[50,0,5]) must NEVER report false 0 from bore inner-outer formula
  const pDistant = runCase(
    'distant_pin_x50',
    'gear g1 teeth=16 module=2 h=10 bore=10 at=[0, 0, 5]\ncylinder pin r=4.85 h=16 axis=z anchor=center at=[50, 0, 5]',
  );
  assert.equal(pDistant.status, 'clear');
  assert.ok(Math.abs(pDistant.minClearanceMm - 27.15) <= 0.05, `distant got ${pDistant.minClearanceMm}`);
});

test('#6248: 7-part curved rotary-tool assembly reuses component B-Reps across round-trip, STEP, decompile, and clearance with zero volume drift', () => {
  const rotaryAsm = `
part mandrel_bit:
  sketch p on xy:
    polygon [[-66, 0.01], [-66, 1.6], [-60, 4.2], [-56, 4.2], [-56, 1.2], [-24, 1.2], [-24, 0.01]]
  revolve bit from p axis=x angle=360

part collet_nut:
  sketch p on xy:
    polygon [[-42, 1.35], [-42, 3.6], [-39, 5.8], [-31, 5.8], [-28, 3.4], [-22, 3.4], [-22, 1.35]]
  revolve collet from p axis=x angle=360
  face_knurl collet face=outer pattern=diamond mode=raised count=28 depth=0.35 len=6.8 start_offset=0.6

part nose_cone:
  sketch p on xy:
    polygon [[-22, 5.2], [-22, 7.6], [-12, 12.2], [-12, 8.8]]
  revolve cone from p axis=x angle=360
  fillet cone r=0.5 edges=left

part housing_upper:
  sketch s0 on yz at=[-12, 0, 0]:
    circle r=12.4
  sketch s1 on yz at=[16, 0, 0]:
    circle r=17.0
  sketch s2 on yz at=[68, 0, 0]:
    circle r=16.0
  loft shell_u from [s0, s1, s2] smooth=true
  box cut_l size=[100, 44, 24] at=[28, 0, -11.9]
  subtract shell_u cut_l
  cylinder bore_u r=9.5 h=76 axis=x at=[28, 0, 0]
  subtract shell_u bore_u

part housing_lower:
  sketch s0 on yz at=[-12, 0, 0]:
    circle r=12.4
  sketch s1 on yz at=[16, 0, 0]:
    circle r=17.0
  sketch s2 on yz at=[68, 0, 0]:
    circle r=16.0
  loft shell_l from [s0, s1, s2] smooth=true
  box cut_u size=[100, 44, 24] at=[28, 0, 11.9]
  subtract shell_l cut_u
  cylinder bore_l r=9.5 h=76 axis=x at=[28, 0, 0]
  subtract shell_l bore_l

part slide_switch:
  sketch sw on xy at=[14, 0, 16.5]:
    rect w=16 h=7
  extrude sw_body from sw h=3.2
  fillet sw_body r=0.6 edges=top

part rear_cap:
  sketch p on xy:
    polygon [[68, 4.0], [68, 15.8], [76, 15.8], [80, 11.0], [80, 4.0]]
  revolve cap from p axis=x angle=360
  face_knurl cap face=outer pattern=straight mode=raised count=24 depth=0.3 len=5.0 start_offset=1.0

place mandrel_bit as mb at=[0, 0, 0]
place collet_nut as cn at=[0, 0, 0]
place nose_cone as nc at=[0, 0, 0]
place housing_upper as hu at=[0, 0, 0.05]
place housing_lower as hl at=[0, 0, -0.05]
place slide_switch as ss at=[0, 0, 0]
place rear_cap as rc at=[0, 0, 0]
mate m1 cylindrical cn mb axis=x
mate m2 fastened nc cn
mate m3 fastened rc hu
`;

  const rt = verifyBarocadRoundTripFixedPoint(rotaryAsm, {
    strictBrep: true,
    checkStepManifold: true,
    requireExactTextFixedPoint: true,
  });
  assert.equal(rt.ok, true, `7-part rotary RT failed: ${rt.errors.join('; ')}`);
  assert.equal(rt.bodyCount, 7);
  assert.equal(rt.roundTripBodyCount, 7);
  assert.ok(rt.volRelErr <= 1e-12, `expected volRelErr <= 1e-12, got ${rt.volRelErr}`);
  assert.ok(rt.maxAabbDiffMm <= 1e-6, `expected maxAabbDiffMm <= 1e-6, got ${rt.maxAabbDiffMm}`);
  assert.equal(rt.exactTextFixedPoint, true);
  assert.equal(rt.meshBoundaryEdges, 0);
  assert.equal(rt.meshNonManifoldEdges, 0);
  assert.equal(rt.stepManifold?.valid, true);
  assert.equal(rt.stepManifold?.closedShellCount, 7);

  // Verify cached per-component B-Reps match direct partBreps(doc) identically on both
  // identity-placed and translated (terminalShift) parts, with remapped face names and O(1) lookup latency.
  const compiled = compileBarocad(rotaryAsm);
  assert.equal(compiled.ok, true);
  if (!compiled.ok) return;
  const tCache0 = performance.now();
  const cached = partBrepsBarocadDocCached(compiled.doc);
  const tCacheMs = performance.now() - tCache0;
  const direct = partBreps(compiled.doc);
  assert.equal(cached.length, direct.length);
  assert.ok(tCacheMs < 100, `expected cached partBrepsBarocadDocCached < 100 ms, got ${tCacheMs.toFixed(1)} ms`);
  for (let i = 0; i < direct.length; i++) {
    assert.equal(cached[i].key, direct[i].key, `body key mismatch at index ${i}`);
    assert.equal(cached[i].brep.faces.length, direct[i].brep.faces.length, `face count mismatch for ${direct[i].key}`);
    const vCached = brepMassProperties(cached[i].brep, 1).volume;
    const vDirect = brepMassProperties(direct[i].brep, 1).volume;
    assert.ok(
      Math.abs(vCached - vDirect) <= 1e-9 * Math.max(1, vDirect),
      `volume mismatch for ${direct[i].key}: cached=${vCached} vs direct=${vDirect}`,
    );
  }

  // Adversarial clearance counter-check: touching curved pair stays exact (0.000 mm, 0 interference),
  // while penetrating coaxial shaft into collet_nut bore (r=1.45 > 1.35) MUST still report real interference.
  const clrClear = analyzeBarocadAssemblyClearance(compiled);
  const colletBit = clrClear.pairs.find(
    (p) => (p.bodyA === 'cn.collet' && p.bodyB === 'mb.bit') || (p.bodyA === 'mb.bit' && p.bodyB === 'cn.collet'),
  );
  assert.ok(colletBit, 'expected cn.collet <-> mb.bit pair');
  assert.equal(colletBit.status, 'tight');
  assert.ok(Math.abs(colletBit.minClearanceMm - 0.15) <= 1e-5, `expected exact 0.15 mm bore gap, got ${colletBit.minClearanceMm}`);

  // Adversarial clearance counter-check:
  // (a) penetrating coaxial shaft into 632-face knurled collet_nut bore (r=1.45 > 1.35) MUST report interference (never falsely cleared!),
  // (b) overlapping smooth loft housing_upper/housing_lower (at z=±0.5 mm overlap) MUST measure exact interference volume > 100 mm³.
  const penetratingAsm = rotaryAsm
    .replace('[-24, 1.2]', '[-24, 1.45]')
    .replace('[-56, 1.2]', '[-56, 1.45]')
    .replace('place housing_upper as hu at=[0, 0, 0.05]', 'place housing_upper as hu at=[0, 0, -0.5]')
    .replace('place housing_lower as hl at=[0, 0, -0.05]', 'place housing_lower as hl at=[0, 0, 0.5]');
  const compiledPen = compileBarocad(penetratingAsm);
  assert.equal(compiledPen.ok, true);
  if (!compiledPen.ok) return;
  const clrPen = analyzeBarocadAssemblyClearance(compiledPen);
  const colletBitPen = clrPen.pairs.find(
    (p) => (p.bodyA === 'cn.collet' && p.bodyB === 'mb.bit') || (p.bodyA === 'mb.bit' && p.bodyB === 'cn.collet'),
  );
  assert.ok(colletBitPen, 'expected penetrating cn.collet <-> mb.bit pair');
  assert.equal(colletBitPen.status, 'interference');
  assert.equal(colletBitPen.minClearanceMm, 0);
  const housingPen = clrPen.pairs.find(
    (p) => (p.bodyA === 'hu.shell_u' && p.bodyB === 'hl.shell_l') || (p.bodyA === 'hl.shell_l' && p.bodyB === 'hu.shell_u'),
  );
  assert.ok(housingPen, 'expected penetrating hu.shell_u <-> hl.shell_l pair');
  assert.equal(housingPen.status, 'interference');
  assert.ok(housingPen.interferenceVolumeMm3 > 100, `expected > 100 mm³ housing overlap, got ${housingPen.interferenceVolumeMm3}`);
});

test('#4419 #3459: .barocad 2-DOF articulated arm lowers mate -> doc.robot -> exportUrdf, exportMjcf, exportUsd (incl. multi_convex), forwardKinematics, and lossless round-trip', () => {
  const armSrc = `
material steel base="#94a3b8" metalness=0.85 roughness=0.25
material alu base="#cbd5e1" metalness=0.80 roughness=0.30

box base size=[60, 60, 20] at=[0, 0, 10] material=steel
sketch l_prof on xy:
  move [0, 0]
  line [80, 0]
  line [80, 16]
  line [16, 16]
  line [16, 64]
  line [0, 64]
  close
extrude arm1 from l_prof h=16 at=[0, 0, 20] material=alu
box arm2 size=[70, 14, 14] at=[110, 8, 28] material=alu

mate shoulder revolute base arm1 axis=z at=[0, 0, 20] limits=[-90, 90] effort=35 velocity=120 damping=0.4
mate elbow revolute arm1 arm2 axis=y at=[80, 8, 28] limits=[-120, 120] effort=18 velocity=150 damping=0.2
`;

  const compiled = compileBarocad(armSrc);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;

  // 1. Verify doc.robot populated cleanly alongside doc.mates and survives readRobot()
  assert.ok(compiled.doc.robot, 'expected compiled.doc.robot to be populated');
  const parsedRobot = readRobot(compiled.doc.robot);
  assert.equal(parsedRobot.version, 1);
  assert.equal(parsedRobot.base, 'base');
  assert.deepEqual(parsedRobot.joints?.shoulder, {
    lower: -90,
    upper: 90,
    effort: 35000,
    velocity: 120,
  });
  assert.deepEqual(parsedRobot.joints?.elbow, {
    lower: -120,
    upper: 120,
    effort: 18000,
    velocity: 150,
  });

  // 2. Build export-ready robot tree and verify exact joints, axes, origins, and SI limits
  const robot = buildBarocadRobot(compiled);
  assert.equal(robot.tree.base, 'base');
  assert.equal(robot.tree.links.length, 3);
  assert.equal(robot.tree.joints.length, 2);
  assert.equal(robot.tree.problems.length, 0);
  const [jShoulder, jElbow] = robot.tree.joints;
  assert.equal(jShoulder.key, 'shoulder');
  assert.equal(jShoulder.type, 'revolute');
  assert.equal(jShoulder.parent, 'base');
  assert.equal(jShoulder.child, 'arm1');
  assert.deepEqual(jShoulder.origin, [0, 0, 20]);
  assert.deepEqual(jShoulder.axis, [0, 0, 1]);
  assert.ok(Math.abs((jShoulder.limit?.lower ?? 0) - (-Math.PI / 2)) < 1e-12);
  assert.ok(Math.abs((jShoulder.limit?.upper ?? 0) - (Math.PI / 2)) < 1e-12);
  assert.ok(Math.abs((jShoulder.limit?.effort ?? 0) - 35) < 1e-12);

  assert.equal(jElbow.key, 'elbow');
  assert.equal(jElbow.type, 'revolute');
  assert.equal(jElbow.parent, 'arm1');
  assert.equal(jElbow.child, 'arm2');
  assert.deepEqual(jElbow.origin, [80, 8, 28]);
  assert.deepEqual(jElbow.axis, [0, 1, 0]);
  assert.ok(Math.abs((jElbow.limit?.lower ?? 0) - (-2 * Math.PI / 3)) < 1e-12);
  assert.ok(Math.abs((jElbow.limit?.upper ?? 0) - (2 * Math.PI / 3)) < 1e-12);

  // 3. Forward kinematics: turn shoulder +90 deg about Z at (0,0,20) -> elbow origin (80,8,28) rotates to (-8, 80, 28)
  const fk = forwardKinematics(robot.tree, { shoulder: Math.PI / 2, elbow: 0 });
  assert.equal(fk.outOfLimits.length, 0);
  assert.equal(fk.unknown.length, 0);
  const mArm2 = fk.motions.get('arm2')!;
  const elbowWorldAfter: [number, number, number] = [
    mArm2.R[0] * 80 + mArm2.R[1] * 8 + mArm2.R[2] * 28 + mArm2.t[0],
    mArm2.R[3] * 80 + mArm2.R[4] * 8 + mArm2.R[5] * 28 + mArm2.t[1],
    mArm2.R[6] * 80 + mArm2.R[7] * 8 + mArm2.R[8] * 28 + mArm2.t[2],
  ];
  assert.ok(Math.abs(elbowWorldAfter[0] - (-8)) < 1e-9, `expected x=-8, got ${elbowWorldAfter[0]}`);
  assert.ok(Math.abs(elbowWorldAfter[1] - 80) < 1e-9, `expected y=80, got ${elbowWorldAfter[1]}`);
  assert.ok(Math.abs(elbowWorldAfter[2] - 28) < 1e-9, `expected z=28, got ${elbowWorldAfter[2]}`);

  // 4. End-to-end URDF, MJCF, and USD export with multi_convex collision decomposition + damping
  const urdfRes = exportUrdf(robot.tree, robot.partOf, 'two_dof_arm', {
    ...robot.urdfOptions,
    collisionMode: 'multi_convex',
  });
  assert.equal(urdfRes.ok, true, urdfRes.ok ? '' : urdfRes.refusals.map((r) => r.message).join('; '));
  if (urdfRes.ok) {
    assert.match(urdfRes.urdf, /<joint name="shoulder" type="revolute">/);
    assert.match(urdfRes.urdf, /<joint name="elbow" type="revolute">/);
    assert.match(urdfRes.urdf, /<dynamics damping="0.4"\/>/);
    assert.match(urdfRes.urdf, /<dynamics damping="0.2"\/>/);
    // Concave L-shaped arm1 decomposes into >= 2 collision STL meshes
    const arm1Cols = urdfRes.urdf.match(/<collision name="arm1_collision_\d+">/g) ?? [];
    assert.ok(arm1Cols.length >= 2, `expected >= 2 multi_convex collisions for concave arm1, got ${arm1Cols.length}`);
  }

  const mjcfRes = exportMjcf(robot.tree, robot.partOf, 'two_dof_arm', [], {
    ...robot.mjcfOptions,
    collisionMode: 'multi_convex',
  });
  assert.equal(mjcfRes.ok, true, mjcfRes.ok ? '' : mjcfRes.refusals.map((r) => r.message).join('; '));
  if (mjcfRes.ok) {
    assert.match(mjcfRes.xml, /<joint name="shoulder" type="hinge"/);
    assert.match(mjcfRes.xml, /<joint name="elbow" type="hinge"/);
    assert.match(mjcfRes.xml, /damping="0.4"/);
    const arm1Geoms = mjcfRes.xml.match(/<geom name="arm1_collision_\d+" type="mesh" mesh="arm1_collision_\d+" group="3"\/>/g) ?? [];
    assert.ok(arm1Geoms.length >= 2);
  }

  const usdRes = exportUsd(robot.tree, robot.partOf, 'two_dof_arm', [], { collisionMode: 'multi_convex' });
  assert.equal(usdRes.ok, true, usdRes.ok ? '' : usdRes.refusals.map((r) => r.message).join('; '));
  if (usdRes.ok) {
    assert.match(usdRes.usda, /def PhysicsRevoluteJoint "shoulder"/);
    assert.match(usdRes.usda, /def PhysicsRevoluteJoint "elbow"/);
    assert.match(usdRes.usda, /def Mesh "collision_1"/);
  }

  // 5. Lossless BaroCAD round-trip fixed-point parity (including effort/velocity/damping!)
  const rt = verifyBarocadRoundTripFixedPoint(armSrc, { requireExactTextFixedPoint: true });
  assert.equal(rt.ok, true, rt.errors.join('; '));
  assert.equal(rt.exactTextFixedPoint, true);
  assert.ok(rt.volRelErr < 1e-6, `expected volRelErr < 1e-6, got ${rt.volRelErr}`);
  assert.match(rt.decompiled1, /effort=35/);
  assert.match(rt.decompiled1, /velocity=120/);
  assert.match(rt.decompiled1, /damping=0.4/);
});

test('#4419 #3459: mate lowering handles slider, cylindrical, fastened, gear mimic, loop closures without cycles, and refuses invalid dynamics options', () => {
  const mechSrc = `
box frame size=[80, 40, 10] at=[0, 0, 5]
box bracket size=[12, 12, 12] at=[30, 0, 16]
box carriage size=[20, 20, 12] at=[0, 0, 20]
box spindle size=[14, 14, 24] at=[0, 0, 40]
box gear_drive size=[16, 16, 8] at=[-25, 0, 18]
box gear_out size=[16, 16, 8] at=[-5, 0, 18]

mate weld1 fastened frame bracket
mate rail1 slider frame carriage axis=x at=[0, 0, 20] limits=[-25, 25] effort=120 velocity=200 damping=0.5
mate cyl1 cylindrical carriage spindle axis=z at=[0, 0, 32] limits=[0, 30]
mate drv_j revolute frame gear_drive axis=z at=[-25, 0, 18]
mate out_j revolute frame gear_out axis=z at=[-5, 0, 18]
mate mesh1 gear gear_drive gear_out ratio=-2
mate loop1 fastened bracket carriage
`;
  const compiled = compileBarocad(mechSrc);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;

  const robot = buildBarocadRobot(compiled);
  assert.equal(robot.tree.base, 'frame');
  // 6 real links + 1 dummy link for cylindrical 2-DOF joint
  assert.equal(robot.tree.links.length, 7);
  // 6 tree joints (weld1 fixed, rail1 prismatic, cyl1#0 prismatic, cyl1#1 continuous, drv_j continuous, out_j continuous)
  assert.equal(robot.tree.joints.length, 6);
  // Closed loop mate kept in loops, zero cycles in tree!
  assert.equal(robot.tree.loops.length, 1);
  assert.equal(robot.tree.loops[0].mates[0], 'loop1');
  const outJoint = robot.tree.joints.find((j) => j.key === 'out_j');
  assert.ok(outJoint?.mimic);
  assert.equal(outJoint.mimic.joint, 'drv_j');
  assert.equal(outJoint.mimic.multiplier, -2);
  // Forward kinematics propagates gear mimic coupling
  const fk = forwardKinematics(robot.tree, { drv_j: 0.5, rail1: 10 });
  assert.ok(Math.abs(fk.values.out_j - (-1.0)) < 1e-12);
  assert.ok(Math.abs(fk.values.rail1 - 10) < 1e-12);

  // Fail-closed validation on bad effort/velocity/damping
  assert.equal(compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\nmate m1 revolute a b effort=0').ok, false);
  assert.equal(compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\nmate m1 revolute a b effort=-10').ok, false);
  assert.equal(compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\nmate m1 revolute a b velocity=0').ok, false);
  assert.equal(compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\nmate m1 revolute a b damping=-0.5').ok, false);
  assert.equal(compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\nmate m1 fastened a b effort=10').ok, false);
  assert.equal(compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\nmate m1 gear a b ratio=-1 damping=0.1').ok, false);
});

test('#4419 #3459 R2 regression: sibling underscore body isolation (arm vs arm_2) and reversed spanning-tree gear mimic parity', () => {
  // CE-1: place arm_sub as arm (`arm.seg`) + sibling `box arm_2` must NEVER leak `arm_2` into `arm`
  const siblingSrc = `
part arm_sub:
  box seg size=[30, 10, 10] at=[15, 0, 15]

box base size=[40, 20, 10] at=[0, 0, 5]
place arm_sub as arm at=[0, 0, 0]
box arm_2 size=[20, 10, 10] at=[45, 0, 15]

mate j1 revolute base arm axis=z at=[0, 0, 10] limits=[-90, 90]
mate j2 revolute arm arm_2 axis=z at=[30, 0, 15] limits=[-90, 90]
`;
  const cSib = compileBarocad(siblingSrc);
  assert.equal(cSib.ok, true, cSib.ok ? '' : cSib.errors.join('; '));
  if (!cSib.ok) return;
  const rSib = buildBarocadRobot(cSib);
  const armPart = rSib.partOf('arm');
  const arm2Part = rSib.partOf('arm_2');
  assert.ok(armPart && arm2Part);
  assert.equal(armPart.bodies.length, 1, `expected only arm.seg in arm, got ${armPart.bodies.map((b) => b.key).join(', ')}`);
  assert.equal(arm2Part.bodies.length, 1);
  assert.ok(Math.abs((armPart.bodies[0].volume ?? 0) - 3000) < 1e-3, `expected exact 3000 mm^3 for arm, got ${armPart.bodies[0].volume}`);
  assert.ok(Math.abs((arm2Part.bodies[0].volume ?? 0) - 2000) < 1e-3, `expected exact 2000 mm^3 for arm_2, got ${arm2Part.bodies[0].volume}`);
  const urdfSib = exportUrdf(rSib.tree, rSib.partOf, 'sib_arm');
  assert.equal(urdfSib.ok, true, urdfSib.ok ? '' : urdfSib.refusals.map((r) => r.message).join('; '));
  if (urdfSib.ok) {
    // Aluminium assumed density = 2.7 g/cm^3 -> 3000 mm^3 = 0.0081 kg (NEVER 0.0135 kg with arm_2 leaked!)
    const armLinkMatch = urdfSib.urdf.match(/<link name="arm">[\s\S]*?<mass value="([^"]+)"\/>/);
    assert.ok(armLinkMatch, 'expected mass element for arm link');
    const armMassKg = Number(armLinkMatch[1]);
    assert.ok(Math.abs(armMassKg - 0.0081) < 1e-6, `expected exact 0.0081 kg for arm, got ${armMassKg}`);
  }

  // CE-3: Reversed spanning-tree edge (`mate j1 revolute g1 base axis=z`) + forward edge (`mate j2 revolute base g2 axis=z`) + `mate gm gear g1 g2 ratio=-1`
  const revGearSrc = `
box base size=[60, 20, 10] at=[0, 0, 5]
box g1 size=[16, 16, 8] at=[-15, 0, 14]
box g2 size=[16, 16, 8] at=[15, 0, 14]

mate j1 revolute g1 base axis=z at=[-15, 0, 14]
mate j2 revolute base g2 axis=z at=[15, 0, 14]
mate gm gear g1 g2 ratio=-1
`;
  const cGear = compileBarocad(revGearSrc);
  assert.equal(cGear.ok, true, cGear.ok ? '' : cGear.errors.join('; '));
  if (!cGear.ok) return;
  const rGear = buildBarocadRobot(cGear);
  assert.equal(rGear.tree.base, 'base');
  const j1 = rGear.tree.joints.find((j) => j.key === 'j1')!;
  const j2 = rGear.tree.joints.find((j) => j.key === 'j2')!;
  assert.deepEqual(j1.axis, [0, 0, -1]);
  assert.deepEqual(j2.axis, [0, 0, 1]);
  assert.ok(j2.mimic, 'expected j2 to mimic j1');
  assert.equal(j2.mimic.joint, 'j1');
  // Since j1.axis = -Z and j2.axis = +Z, world-space counter-rotation (ratio=-1) requires q_j2 = +1 * q_j1!
  assert.equal(j2.mimic.multiplier, 1);

  // Verify physical world-space counter-rotation via forwardKinematics:
  // At j1 = +0.5 rad about [0,0,-1], g1 turns -0.5 rad about +Z, so g2 MUST turn +0.5 rad about +Z!
  const fkGear = forwardKinematics(rGear.tree, { j1: 0.5 });
  const m1 = fkGear.motions.get('g1')!;
  const m2 = fkGear.motions.get('g2')!;
  const yaw1 = Math.atan2(m1.R[3], m1.R[0]);
  const yaw2 = Math.atan2(m2.R[3], m2.R[0]);
  assert.ok(Math.abs(yaw1 - (-0.5)) < 1e-12, `expected g1 world yaw -0.5 rad, got ${yaw1}`);
  assert.ok(Math.abs(yaw2 - 0.5) < 1e-12, `expected g2 world yaw +0.5 rad (counter-rotating), got ${yaw2}`);
});

test('place ... on <target>.<face> seats all 6 canonical world faces with exact AABB contact and zero interference', () => {
  const src = `
part housing:
  box body size=[80, 50, 30]
part cap_z:
  box plate size=[40, 20, 6]
part cap_x:
  box plate size=[8, 24, 16]
part cap_y:
  box plate size=[22, 10, 14]

place housing as housing at=[10, -5, 15]
place cap_z as on_top on housing.top
place cap_z as on_bottom on housing.bottom
place cap_x as on_front on housing.front
place cap_x as on_back on housing.back
place cap_y as on_left on housing.left
place cap_y as on_right on housing.right
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  const ev = evaluateDoc(res.doc, 1);
  assert.equal(ev.ok, true);
  if (!ev.ok) return;
  const boundsOf = (prefix: string) => {
    const matches = ev.bodies.filter((b) => res.doc.bodies?.[b.key]?.name?.startsWith(`${prefix}.`) || res.doc.bodies?.[b.key]?.name === prefix);
    assert.ok(matches.length >= 1, `expected body for ${prefix}`);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const b of matches) {
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a], b.mesh.bounds.min[a]);
        max[a] = Math.max(max[a], b.mesh.bounds.max[a]);
      }
    }
    return { min, max };
  };
  const h = boundsOf('housing');
  const cx = 0.5 * (h.min[0] + h.max[0]);
  const cy = 0.5 * (h.min[1] + h.max[1]);
  const cz = 0.5 * (h.min[2] + h.max[2]);
  const eps = 1e-4;

  const top = boundsOf('on_top');
  assert.ok(Math.abs(top.min[2] - h.max[2]) < eps, `top contact: ${top.min[2]} vs ${h.max[2]}`);
  assert.ok(Math.abs(0.5 * (top.min[0] + top.max[0]) - cx) < eps);
  assert.ok(Math.abs(0.5 * (top.min[1] + top.max[1]) - cy) < eps);

  const bot = boundsOf('on_bottom');
  assert.ok(Math.abs(bot.max[2] - h.min[2]) < eps, `bottom contact: ${bot.max[2]} vs ${h.min[2]}`);
  assert.ok(Math.abs(0.5 * (bot.min[0] + bot.max[0]) - cx) < eps);
  assert.ok(Math.abs(0.5 * (bot.min[1] + bot.max[1]) - cy) < eps);

  const front = boundsOf('on_front');
  assert.ok(Math.abs(front.min[0] - h.max[0]) < eps, `front contact: ${front.min[0]} vs ${h.max[0]}`);
  assert.ok(Math.abs(0.5 * (front.min[1] + front.max[1]) - cy) < eps);
  assert.ok(Math.abs(0.5 * (front.min[2] + front.max[2]) - cz) < eps);

  const back = boundsOf('on_back');
  assert.ok(Math.abs(back.max[0] - h.min[0]) < eps, `back contact: ${back.max[0]} vs ${h.min[0]}`);
  assert.ok(Math.abs(0.5 * (back.min[1] + back.max[1]) - cy) < eps);
  assert.ok(Math.abs(0.5 * (back.min[2] + back.max[2]) - cz) < eps);

  const left = boundsOf('on_left');
  assert.ok(Math.abs(left.min[1] - h.max[1]) < eps, `left contact: ${left.min[1]} vs ${h.max[1]}`);
  assert.ok(Math.abs(0.5 * (left.min[0] + left.max[0]) - cx) < eps);
  assert.ok(Math.abs(0.5 * (left.min[2] + left.max[2]) - cz) < eps);

  const right = boundsOf('on_right');
  assert.ok(Math.abs(right.max[1] - h.min[1]) < eps, `right contact: ${right.max[1]} vs ${h.min[1]}`);
  assert.ok(Math.abs(0.5 * (right.min[0] + right.max[0]) - cx) < eps);
  assert.ok(Math.abs(0.5 * (right.min[2] + right.max[2]) - cz) < eps);

  const clr = analyzeBarocadAssemblyClearance(res);
  assert.equal(clr.hasInterference, false, 'expected zero interference across all 6 seated faces');
  assert.equal(clr.volumetricInterferenceCount, 0);
  assert.equal(clr.touchingCount, 6);

  const rt = verifyBarocadRoundTripFixedPoint(src);
  assert.equal(rt.ok, true, rt.ok ? '' : JSON.stringify(rt));
});

test('place ... on supports gap, flush, negative press-fit, chained stacking, rot, explicit at=, and trailing as', () => {
  const stackSrc = `
part base:
  box b size=[60, 40, 20]
part mid:
  box b size=[40, 30, 12]
part cap:
  box b size=[20, 10, 6]
part foot:
  box b size=[8, 8, 5]
part tab:
  box b size=[30, 10, 6]

place base at=[0, 0, 10]
place mid on base.top flush=true as mid_part
place cap on mid_part.top gap=0.5 as cap_part
place foot on base.bottom at=[20, -12, 999]
place tab as press_tab on base.front gap=-0.2 rot=[0, 90, 0]
place tab on base.left rot=[0, 0, 90] gap=1.0 as side_tab
`;
  const res = compileBarocad(stackSrc);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  const ev = evaluateDoc(res.doc, 1);
  assert.equal(ev.ok, true);
  if (!ev.ok) return;
  const boundsOf = (prefix: string) => {
    const b = ev.bodies.find((x) => res.doc.bodies?.[x.key]?.name?.startsWith(`${prefix}.`));
    assert.ok(b, `missing body for ${prefix}`);
    return b.mesh.bounds;
  };
  const eps = 1e-4;
  const baseB = boundsOf('base_1');
  const midB = boundsOf('mid_part');
  const capB = boundsOf('cap_part');
  const footB = boundsOf('foot_1');
  const pressB = boundsOf('press_tab');
  const sideB = boundsOf('side_tab');

  // Chained stacking: base [0..20], mid [20..32] flush, cap [32.5..38.5] gap=0.5
  assert.ok(Math.abs(midB.min[2] - baseB.max[2]) < eps, `mid flush: ${midB.min[2]} vs ${baseB.max[2]}`);
  assert.ok(Math.abs(capB.min[2] - (midB.max[2] + 0.5)) < eps, `cap gap=0.5: ${capB.min[2]} vs ${midB.max[2] + 0.5}`);

  // Explicit tangential at=[20, -12, 999] ignores Z and seats flush on bottom
  assert.ok(Math.abs(0.5 * (footB.min[0] + footB.max[0]) - 20) < eps);
  assert.ok(Math.abs(0.5 * (footB.min[1] + footB.max[1]) - (-12)) < eps);
  assert.ok(Math.abs(footB.max[2] - baseB.min[2]) < eps);

  // Rotated [0, 90, 0] tab has X-thickness 6 (was Z=6) and presses -0.2 into front (+X)
  assert.ok(Math.abs((pressB.max[0] - pressB.min[0]) - 6) < eps);
  assert.ok(Math.abs(pressB.min[0] - (baseB.max[0] - 0.2)) < eps);

  // Trailing `as side_tab` with rot=[0, 0, 90] has Y-width 30 (was X=30) and gap=1.0 on left (+Y)
  assert.ok(Math.abs((sideB.max[1] - sideB.min[1]) - 30) < eps);
  assert.ok(Math.abs(sideB.min[1] - (baseB.max[1] + 1.0)) < eps);
});

test('place ... on rejects invalid face, missing target, dangling gap/flush, conflicting flush+gap, and non-finite gap', () => {
  const cases: { name: string; src: string; expectRe: RegExp }[] = [
    {
      name: 'invalid face',
      src: 'part a:\n  box b size=[10,10,10]\nplace a\nplace a on a.up',
      expectRe: /Invalid place on face "up"/,
    },
    {
      name: 'missing face dot',
      src: 'part a:\n  box b size=[10,10,10]\nplace a\nplace a on a',
      expectRe: /Invalid place on target "a"/,
    },
    {
      name: 'unknown target',
      src: 'part a:\n  box b size=[10,10,10]\nplace a on missing.top',
      expectRe: /target part\/instance "missing" has not been placed yet/,
    },
    {
      name: 'gap without on',
      src: 'part a:\n  box b size=[10,10,10]\nplace a gap=0.5',
      expectRe: /place gap= requires on/,
    },
    {
      name: 'flush without on',
      src: 'part a:\n  box b size=[10,10,10]\nplace a flush=true',
      expectRe: /place flush= requires on/,
    },
    {
      name: 'flush=true with gap=',
      src: 'part a:\n  box b size=[10,10,10]\nplace a\nplace a on a.top flush=true gap=1',
      expectRe: /cannot combine flush=true with gap=/,
    },
    {
      name: 'flush=false with on',
      src: 'part a:\n  box b size=[10,10,10]\nplace a\nplace a on a.top flush=false',
      expectRe: /flush=false is not supported/,
    },
    {
      name: 'non-finite gap',
      src: 'part a:\n  box b size=[10,10,10]\nplace a\nplace a on a.top gap=1/0',
      expectRe: /Division by zero|finite/,
    },
    {
      name: 'duplicate on',
      src: 'part a:\n  box b size=[10,10,10]\nplace a\nplace a on a.top on a.bottom',
      expectRe: /Duplicate "on" clause/,
    },
  ];
  for (const tc of cases) {
    const r = compileBarocad(tc.src);
    assert.equal(r.ok, false, `expected failure for ${tc.name}`);
    if (!r.ok) {
      assert.match(r.errors.join('; '), tc.expectRe, `unexpected error for ${tc.name}: ${r.errors.join('; ')}`);
    }
  }
});

test('explode grid=true z_ground=true gap=18 lays out 4 stacked/overlapping parts with >=18mm gap, minZ=0, and valid B-Rep', () => {
  const src = `
material alu base="#cbd5e1" metalness=0.8 roughness=0.3
material red base="#ef4444" metalness=0.2 roughness=0.5
box part_a size=[30, 20, 12] at=[0, 0, 5] material=alu
box part_b size=[24, 36, 18] at=[2, 3, 17] material=red
box part_c size=[18, 18, 10] at=[-4, 1, 35] material=alu
box part_d size=[40, 22, 14] at=[5, -6, 45] material=red
explode grid=true z_ground=true gap=18
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  const ev = evaluateDoc(res.doc, 1);
  assert.equal(ev.ok, true);
  if (!ev.ok) return;
  assert.equal(ev.bodies.length, 4);

  const eps = 1e-4;
  for (const body of ev.bodies) {
    assert.ok(
      res.doc.bodies?.[body.key],
      `missing doc.bodies metadata for ${body.key} (doc.bodies=${Object.keys(res.doc.bodies ?? {}).join(',')}, ev=${ev.bodies.map((x) => x.key).join(',')}, outputs=${Object.keys(res.doc.outputs ?? {}).join(',')})`,
    );
    assert.ok(res.render?.bodyAppearances?.[body.key], `missing bodyAppearances for ${body.key}`);
    const minZ = body.mesh.bounds.min[2];
    assert.ok(Math.abs(minZ) < eps, `expected minZ=0 for ${body.key}, got ${minZ}`);
  }

  for (let i = 0; i < ev.bodies.length; i++) {
    for (let j = i + 1; j < ev.bodies.length; j++) {
      const a = ev.bodies[i].mesh.bounds;
      const b = ev.bodies[j].mesh.bounds;
      const xGap = Math.max(a.min[0] - b.max[0], b.min[0] - a.max[0]);
      const yGap = Math.max(a.min[1] - b.max[1], b.min[1] - a.max[1]);
      const maxPlanarGap = Math.max(xGap, yGap);
      assert.ok(
        maxPlanarGap >= 18 - eps,
        `expected pairwise gap >= 18 mm between body ${i} and ${j}, got xGap=${xGap}, yGap=${yGap}`,
      );
    }
  }

  const breps = partBreps(res.doc);
  assert.equal(breps.length, 4, `expected 4 B-Reps from partBreps, got ${breps.length}`);
  for (const { key, brep } of breps) {
    const rep = checkBrep(brep, { strict: true });
    assert.equal(rep.valid, true, `strict checkBrep failed for ${key}: ${rep.issues.join('; ')}`);
  }
});

test('explode axis=y factor=2.0 from=base keeps anchor stationary and shifts others by (ci - c0) * (factor - 1)', () => {
  const baseSrc = `
box base size=[20, 10, 10] at=[0, 0, 0]
box left_cap size=[16, 8, 8] at=[0, -20, 0]
box right_cap size=[16, 12, 8] at=[0, 30, 0]
`;
  const explodedSrc = `${baseSrc}\nexplode axis=y factor=2.0 from=base\n`;

  const r0 = compileBarocad(baseSrc);
  const r1 = compileBarocad(explodedSrc);
  assert.equal(r0.ok, true, r0.ok ? '' : r0.errors.join('; '));
  assert.equal(r1.ok, true, r1.ok ? '' : r1.errors.join('; '));
  if (!r0.ok || !r1.ok) return;

  const ev0 = evaluateDoc(r0.doc, 1);
  const ev1 = evaluateDoc(r1.doc, 1);
  assert.equal(ev0.ok, true);
  assert.equal(ev1.ok, true);
  if (!ev0.ok || !ev1.ok) return;

  const centerY = (doc: typeof r0.doc, bodies: typeof ev0.bodies, name: string): number => {
    const b = bodies.find((x) => doc.bodies?.[x.key]?.name === name);
    assert.ok(b, `missing body named "${name}"`);
    return 0.5 * (b.mesh.bounds.min[1] + b.mesh.bounds.max[1]);
  };

  const c0 = centerY(r0.doc, ev0.bodies, 'base');
  const c0After = centerY(r1.doc, ev1.bodies, 'base');
  const eps = 1e-4;
  assert.ok(Math.abs(c0After - c0) < eps, `anchor base shifted by ${c0After - c0}`);

  for (const name of ['left_cap', 'right_cap']) {
    const before = centerY(r0.doc, ev0.bodies, name);
    const after = centerY(r1.doc, ev1.bodies, name);
    const expected = before + (before - c0) * (2.0 - 1.0);
    assert.ok(
      Math.abs(after - expected) < eps,
      `${name} expected centerY=${expected}, got ${after} (before=${before}, c0=${c0})`,
    );
  }
});

test('#6456 explode moves a belt and its wheels as one rigid drive and round-trips across radial/axis/grid modes', () => {
  const groove = 'groove=[[-1.5, 0], [-0.8, 1.8], [0.8, 1.8], [1.5, 0]]';
  const baseLines = [
    'box base size=[200, 140, 10] anchor=base at=[0, 0, -10]',
    'box tower size=[20, 20, 40] anchor=base at=[70, 50, 0]',
    'part belt_drive:',
    `  pulley p1 type=timing pitch=5 offset=0.57 ${groove} teeth=16 w=10 bore=6 at=[-40, 20, 0]`,
    `  pulley p2 type=timing pitch=5 offset=0.57 ${groove} teeth=24 w=10 bore=6 at=[40, -25, 0]`,
    '  belt b1 wheels=[p1, p2]',
    'place belt_drive as bd1 at=[0, 0, 5]',
  ];
  const r0 = compileBarocad(baseLines.join('\n'), 'issue-6456-base');
  assert.equal(r0.ok, true, r0.ok ? '' : r0.errors.join('; '));
  if (!r0.ok) return;
  const ev0 = evaluateDoc(r0.doc, 1);
  assert.equal(ev0.ok, true);
  if (!ev0.ok) return;
  const centerOf = (doc: typeof r0.doc, bodies: typeof ev0.bodies, name: string): [number, number, number] => {
    const b = bodies.find((x) => doc.bodies?.[x.key]?.name === name);
    assert.ok(b, `missing body named "${name}"`);
    const { min, max } = b.mesh.bounds;
    return [0.5 * (min[0] + max[0]), 0.5 * (min[1] + max[1]), 0.5 * (min[2] + max[2])];
  };
  const drive = ['bd1.p1', 'bd1.p2', 'bd1.b1'] as const;
  for (const directive of ['explode radial=true factor=1.6', 'explode axis=x factor=1.8', 'explode grid=true gap=20']) {
    const src = [...baseLines, directive].join('\n');
    const r1 = compileBarocad(src, 'issue-6456');
    assert.equal(r1.ok, true, `${directive}: ${r1.ok ? '' : r1.errors.join('; ')}`);
    if (!r1.ok) continue;
    const ev1 = evaluateDoc(r1.doc, 1);
    assert.equal(ev1.ok, true);
    if (!ev1.ok) continue;
    const shiftOf = (name: string) => {
      const a = centerOf(r0.doc, ev0.bodies, name);
      const b = centerOf(r1.doc, ev1.bodies, name);
      return [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    };
    const ref = shiftOf(drive[0]);
    assert.ok(Math.hypot(ref[0], ref[1], ref[2]) > 1, `${directive}: belt drive did not move (${ref})`);
    for (const name of drive.slice(1)) {
      const s = shiftOf(name);
      assert.ok(Math.hypot(s[0] - ref[0], s[1] - ref[1], s[2] - ref[2]) < 1e-6, `${directive}: ${name} shift ${s} != ${ref}`);
    }
    const rep = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true, compiled: r1 });
    assert.equal(rep.ok, true, `${directive}: ${rep.errors.join('; ')}`);
    assert.ok(rep.roundTripVolRelErr !== null && rep.roundTripVolRelErr <= 1e-6, `${directive}: relErr=${rep.roundTripVolRelErr}`);
  }

  // Adversarial: from=<wheel> anchors the whole drive, a decal on a wheel follows the drive,
  // and a drilled (subtract) wheel stays in the rigid group.
  const variants: readonly { label: string; extra: readonly string[]; directive: string; anchored?: true; members?: readonly string[] }[] = [
    { label: 'from=wheel radial', extra: [], directive: 'explode radial=true factor=1.6 from=bd1.p1', anchored: true },
    { label: 'from=wheel axis', extra: [], directive: 'explode axis=x factor=2 from=bd1.p2', anchored: true },
    { label: 'decal on wheel', extra: ['  engrave p2 text="A" depth=0.15 size=4 face=top at=[0, 8] mode=decal'], directive: 'explode radial=true factor=1.6' },
    { label: 'drilled wheel', extra: ['  cylinder hole r=2 h=30 axis=z at=[-40, 28, 0]', '  subtract p1 hole'], directive: 'explode radial=true factor=1.6' },
    {
      label: 'serpentine shared wheel',
      extra: [`  pulley p3 type=timing pitch=5 offset=0.57 ${groove} teeth=16 w=10 bore=6 at=[100, 20, 0]`, '  belt b2 wheels=[p2, p3]'],
      directive: 'explode radial=true factor=1.6',
      members: [...drive, 'bd1.p3', 'bd1.b2'],
    },
  ];
  for (const v of variants) {
    const lines = [...baseLines.slice(0, 6), ...v.extra, baseLines[6]];
    const before = compileBarocad(lines.join('\n'), 'issue-6456-v0');
    const src = [...lines, v.directive].join('\n');
    const after = compileBarocad(src, 'issue-6456-v1');
    assert.equal(before.ok && after.ok, true, `${v.label}: ${after.ok ? '' : after.errors.join('; ')}`);
    if (!before.ok || !after.ok) continue;
    const e0 = evaluateDoc(before.doc, 1);
    const e1 = evaluateDoc(after.doc, 1);
    if (!e0.ok || !e1.ok) { assert.fail(`${v.label}: evaluateDoc failed`); continue; }
    const shifts = (v.members ?? drive).map((name) => {
      const a = centerOf(before.doc, e0.bodies, name);
      const b = centerOf(after.doc, e1.bodies, name);
      return [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    });
    for (const s of shifts.slice(1)) {
      assert.ok(Math.hypot(s[0] - shifts[0][0], s[1] - shifts[0][1], s[2] - shifts[0][2]) < 1e-6, `${v.label}: drive not rigid ${JSON.stringify(shifts)}`);
    }
    // Anchored drive stays put in XY (radial may still apply the global z_ground lift).
    if (v.anchored) assert.ok(Math.hypot(shifts[0][0], shifts[0][1]) < 1e-6, `${v.label}: anchored drive moved ${shifts[0]}`);
    const rep = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true, compiled: after });
    assert.equal(rep.ok, true, `${v.label}: ${rep.errors.join('; ')}`);
  }
});

test('explode rejects invalid combinations, out-of-range values, missing anchor, invalid axis, and duplicates', () => {
  const cases: { name: string; src: string; expectRe: RegExp }[] = [
    {
      name: 'grid=true with axis=y',
      src: 'box a size=[10,10,10]\nexplode grid=true axis=y',
      expectRe: /cannot combine grid=true with axis=/,
    },
    {
      name: 'negative gap',
      src: 'box a size=[10,10,10]\nexplode grid=true gap=-5',
      expectRe: /gap must be a finite length >= 0/,
    },
    {
      name: 'factor < 1',
      src: 'box a size=[10,10,10]\nexplode axis=x factor=0.5',
      expectRe: /factor must be a finite scalar >= 1\.0/,
    },
    {
      name: 'unknown from anchor',
      src: 'box a size=[10,10,10]\nexplode axis=z factor=2 from=missing',
      expectRe: /from="missing" did not match any solid body/,
    },
    {
      name: 'invalid axis',
      src: 'box a size=[10,10,10]\nexplode axis=w factor=2',
      expectRe: /Invalid explode axis "w"/,
    },
    {
      name: 'duplicate explode',
      src: 'box a size=[10,10,10]\nexplode grid=true\nexplode axis=y factor=2',
      expectRe: /Duplicate explode directive/,
    },
    {
      name: 'unknown key',
      src: 'box a size=[10,10,10]\nexplode grid=true bogus=1',
      expectRe: /Unknown option "bogus" on explode/,
    },
  ];
  for (const tc of cases) {
    const r = compileBarocad(tc.src);
    assert.equal(r.ok, false, `expected failure for ${tc.name}`);
    if (!r.ok) {
      assert.match(r.errors.join('; '), tc.expectRe, `unexpected error for ${tc.name}: ${r.errors.join('; ')}`);
    }
  }
});

test('place coaxial=<host>.axis aligns knob to off-center shaft with exact on gap and standalone collar', () => {
  const src = `
part block:
  box b size=[80, 60, 12]
part d_shaft:
  cylinder s r=4 h=40
part brass_knob:
  cylinder k r=10 h=8
part collar:
  cylinder c r=7 h=6

place block as block at=[0, 0, 0]
place d_shaft as shaft at=[25, -18, 0]
place brass_knob as knob coaxial=shaft.axis on block.top gap=0.2
place collar as col coaxial=shaft.axis
place collar coaxial=shaft.axis at=[0, 0, 30] as top_col
place brass_knob coaxial=shaft.axis on block.top flush=true as flush_knob
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  const ev = evaluateDoc(res.doc, 1);
  assert.equal(ev.ok, true);
  if (!ev.ok) return;

  const boundsOf = (prefix: string) => {
    const matches = ev.bodies.filter((b) => res.doc.bodies?.[b.key]?.name?.startsWith(`${prefix}.`) || res.doc.bodies?.[b.key]?.name === prefix);
    assert.ok(matches.length >= 1, `expected body for ${prefix}`);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const b of matches) {
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a], b.mesh.bounds.min[a]);
        max[a] = Math.max(max[a], b.mesh.bounds.max[a]);
      }
    }
    return {
      min,
      max,
      center: [0.5 * (min[0] + max[0]), 0.5 * (min[1] + max[1]), 0.5 * (min[2] + max[2])] as [number, number, number],
      bodies: matches,
    };
  };

  const eps = 1e-4;
  const blk = boundsOf('block');
  const knob = boundsOf('knob');
  assert.ok(Math.abs(knob.center[0] - 25) < eps, `knob cx expected 25, got ${knob.center[0]}`);
  assert.ok(Math.abs(knob.center[1] - -18) < eps, `knob cy expected -18, got ${knob.center[1]}`);
  assert.ok(Math.abs((knob.min[2] - blk.max[2]) - 0.2) < eps, `knob gap expected 0.2, got ${knob.min[2] - blk.max[2]}`);

  const shaft = boundsOf('shaft');
  const col = boundsOf('col');
  assert.ok(Math.abs(col.center[0] - 25) < eps, `col cx expected 25, got ${col.center[0]}`);
  assert.ok(Math.abs(col.center[1] - -18) < eps, `col cy expected -18, got ${col.center[1]}`);
  assert.ok(Math.abs(col.center[2] - shaft.center[2]) < eps, `col cz expected shaft cz ${shaft.center[2]}, got ${col.center[2]}`);

  const topCol = boundsOf('top_col');
  assert.ok(Math.abs(topCol.center[0] - 25) < eps, `top_col cx expected 25, got ${topCol.center[0]}`);
  assert.ok(Math.abs(topCol.center[1] - -18) < eps, `top_col cy expected -18, got ${topCol.center[1]}`);
  assert.ok(Math.abs(topCol.center[2] - 30) < eps, `top_col centerZ expected 30, got ${topCol.center[2]}`);

  const flushKnob = boundsOf('flush_knob');
  assert.ok(Math.abs(flushKnob.center[0] - 25) < eps);
  assert.ok(Math.abs(flushKnob.center[1] - -18) < eps);
  assert.ok(Math.abs(flushKnob.min[2] - blk.max[2]) < eps);
});

test('place coaxial=<host>.bore snaps pin to exact off-center cylindrical bore axis', () => {
  const src = `
part plate:
  box p size=[60, 50, 10]
  hole p d=10 at=[12, -8, 0] through=true
part pin:
  cylinder c r=4.8 h=18

place plate as plate at=[0, 0, 0]
place pin as pin coaxial=plate.bore on plate.top
place pin as pin1 coaxial=plate.bore_1 on plate.top gap=0.5
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  const ev = evaluateDoc(res.doc, 1);
  assert.equal(ev.ok, true);
  if (!ev.ok) return;

  const boundsOf = (prefix: string) => {
    const matches = ev.bodies.filter((b) => res.doc.bodies?.[b.key]?.name?.startsWith(`${prefix}.`) || res.doc.bodies?.[b.key]?.name === prefix);
    assert.ok(matches.length >= 1, `expected body for ${prefix}`);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const b of matches) {
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a], b.mesh.bounds.min[a]);
        max[a] = Math.max(max[a], b.mesh.bounds.max[a]);
      }
    }
    return {
      min,
      max,
      center: [0.5 * (min[0] + max[0]), 0.5 * (min[1] + max[1]), 0.5 * (min[2] + max[2])] as [number, number, number],
    };
  };

  const eps = 1e-4;
  const plate = boundsOf('plate');
  const pin = boundsOf('pin');
  assert.ok(Math.abs(pin.center[0] - 12) < eps, `pin cx expected 12, got ${pin.center[0]}`);
  assert.ok(Math.abs(pin.center[1] - -8) < eps, `pin cy expected -8, got ${pin.center[1]}`);
  assert.ok(Math.abs(pin.min[2] - plate.max[2]) < eps, `pin minZ expected ${plate.max[2]}, got ${pin.min[2]}`);

  const pin1 = boundsOf('pin1');
  assert.ok(Math.abs(pin1.center[0] - 12) < eps, `pin1 cx expected 12, got ${pin1.center[0]}`);
  assert.ok(Math.abs(pin1.center[1] - -8) < eps, `pin1 cy expected -8, got ${pin1.center[1]}`);
  assert.ok(Math.abs((pin1.min[2] - plate.max[2]) - 0.5) < eps, `pin1 gap expected 0.5, got ${pin1.min[2] - plate.max[2]}`);
});

test('place coaxial= rejects missing host, missing dot, invalid syntax, and unknown bore ref', () => {
  const cases: { name: string; src: string; expectRe: RegExp }[] = [
    {
      name: 'missing host',
      src: 'part p:\n  cylinder c r=4 h=10\nplace p coaxial=missing.axis',
      expectRe: /target host "missing" has not been placed yet/,
    },
    {
      name: 'missing dot',
      src: 'part p:\n  cylinder c r=4 h=10\nplace p\nplace p coaxial=no_dot',
      expectRe: /Invalid place coaxial target "no_dot"/,
    },
    {
      name: 'extra dot',
      src: 'part p:\n  cylinder c r=4 h=10\nplace p\nplace p coaxial=a.b.c',
      expectRe: /Invalid place coaxial target "a\.b\.c"/,
    },
    {
      name: 'nonexistent bore on plate',
      src: 'part plate:\n  box b size=[40,40,10]\n  hole b d=8 at=[10,0,0] through=true\npart pin:\n  cylinder c r=3 h=10\nplace plate\nplace pin coaxial=plate.nonexistent_bore',
      expectRe: /cylindrical reference "nonexistent_bore" not found/,
    },
    {
      name: 'bore on box with no cylinders',
      src: 'part blk:\n  box b size=[20,20,10]\npart pin:\n  cylinder c r=3 h=10\nplace blk\nplace pin coaxial=blk.bore',
      expectRe: /host has no cylindrical faces/,
    },
    {
      name: 'bore_2 when only 1 bore exists',
      src: 'part plate:\n  box b size=[40,40,10]\n  hole b d=8 at=[10,0,0] through=true\npart pin:\n  cylinder c r=3 h=10\nplace plate\nplace pin coaxial=plate.bore_2',
      expectRe: /found 1 candidate bore axis/,
    },
  ];
  for (const tc of cases) {
    const r = compileBarocad(tc.src);
    assert.equal(r.ok, false, `expected failure for ${tc.name}`);
    if (!r.ok) {
      assert.match(r.errors.join('; '), tc.expectRe, `unexpected error for ${tc.name}: ${r.errors.join('; ')}`);
    }
  }
});

test('place coaxial=<host>.axis infers horizontal X/Y and vertical Z cylinder axes when on is omitted', () => {
  // Exact minimal repro from #6327 (axis=y host at z=82)
  const ySrc = `
part pitch_shaft_tpl:
  cylinder psh r=4.0 h=84 axis=y at=[0, 0, 0]

place pitch_shaft_tpl as pitch_shaft at=[0, 0, 82]

part pitch_collar_tpl:
  tube pc od=15 id=8.2 h=4 axis=y

place pitch_collar_tpl as pitch_collar_l coaxial=pitch_shaft.axis at=[0, 38, 0]
place pitch_collar_tpl as pitch_collar_r coaxial=pitch_shaft.axis at=[0, -38, 0]
`;
  const yRes = compileBarocad(ySrc);
  assert.equal(yRes.ok, true, yRes.ok ? '' : yRes.errors.join('; '));
  if (!yRes.ok) return;
  const yEval = evaluateDoc(yRes.doc, 1);
  assert.equal(yEval.ok, true);
  if (!yEval.ok) return;
  const centerOf = (evalRes: typeof yEval, doc: typeof yRes.doc, prefix: string): [number, number, number] => {
    const matches = evalRes.bodies.filter((b) => {
      const name = doc.bodies?.[b.key]?.name ?? '';
      return name === prefix || name.startsWith(`${prefix}.`);
    });
    assert.ok(matches.length > 0, `expected body for ${prefix}`);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const b of matches) {
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a], b.mesh.bounds.min[a]);
        max[a] = Math.max(max[a], b.mesh.bounds.max[a]);
      }
    }
    return [0.5 * (min[0] + max[0]), 0.5 * (min[1] + max[1]), 0.5 * (min[2] + max[2])];
  };
  const eps = 1e-3;
  const cl = centerOf(yEval, yRes.doc, 'pitch_collar_l');
  const cr = centerOf(yEval, yRes.doc, 'pitch_collar_r');
  assert.ok(Math.abs(cl[0] - 0) < eps && Math.abs(cl[1] - 38) < eps && Math.abs(cl[2] - 82) < eps, `pitch_collar_l center: ${JSON.stringify(cl)}`);
  assert.ok(Math.abs(cr[0] - 0) < eps && Math.abs(cr[1] - -38) < eps && Math.abs(cr[2] - 82) < eps, `pitch_collar_r center: ${JSON.stringify(cr)}`);
  const yClr = analyzeBarocadAssemblyClearance(yRes);
  assert.equal(yClr.overlappingPairs.length, 0, `expected 0 interferences for axis=y, got ${JSON.stringify(yClr.overlappingPairs)}`);
  assert.equal(yClr.coplanarOverlaps?.length ?? 0, 0, `expected 0 coplanar overlaps for axis=y`);

  // axis=x horizontal host
  const xSrc = `
part shaft_x:
  cylinder sx r=4.0 h=84 axis=x at=[0, 0, 0]
place shaft_x as sx at=[0, 15, 60]
part collar_x:
  tube cx od=15 id=8.2 h=4 axis=x
place collar_x as cx_p coaxial=sx.axis at=[30, 0, 0]
place collar_x as cx_n coaxial=sx.axis at=[-30, 0, 0]
`;
  const xRes = compileBarocad(xSrc);
  assert.equal(xRes.ok, true, xRes.ok ? '' : xRes.errors.join('; '));
  if (!xRes.ok) return;
  const xEval = evaluateDoc(xRes.doc, 1);
  assert.equal(xEval.ok, true);
  if (!xEval.ok) return;
  const cxp = centerOf(xEval, xRes.doc, 'cx_p');
  const cxn = centerOf(xEval, xRes.doc, 'cx_n');
  assert.ok(Math.abs(cxp[0] - 30) < eps && Math.abs(cxp[1] - 15) < eps && Math.abs(cxp[2] - 60) < eps, `cx_p center: ${JSON.stringify(cxp)}`);
  assert.ok(Math.abs(cxn[0] - -30) < eps && Math.abs(cxn[1] - 15) < eps && Math.abs(cxn[2] - 60) < eps, `cx_n center: ${JSON.stringify(cxn)}`);

  // axis=z vertical host
  const zSrc = `
part shaft_z:
  cylinder sz r=4.0 h=84 axis=z at=[0, 0, 0]
place shaft_z as sz at=[12, -8, 0]
part collar_z:
  tube cz od=15 id=8.2 h=4 axis=z
place collar_z as cz_1 coaxial=sz.axis at=[0, 0, 25]
`;
  const zRes = compileBarocad(zSrc);
  assert.equal(zRes.ok, true, zRes.ok ? '' : zRes.errors.join('; '));
  if (!zRes.ok) return;
  const zEval = evaluateDoc(zRes.doc, 1);
  assert.equal(zEval.ok, true);
  if (!zEval.ok) return;
  const cz1 = centerOf(zEval, zRes.doc, 'cz_1');
  assert.ok(Math.abs(cz1[0] - 12) < eps && Math.abs(cz1[1] - -8) < eps && Math.abs(cz1[2] - 25) < eps, `cz_1 center: ${JSON.stringify(cz1)}`);
});

test('place ... on <target>.<face> accepts standalone flush flag and preserves strict rejections', () => {
  // Exact minimal repro from #6320
  const okSrc = `
part base:
  box b size=[40, 40, 10] at=[0, 0, 5]
part cap:
  box c size=[20, 20, 6] at=[0, 0, 3]
place base as b1 at=[0, 0, 0]
place cap as c1 on b1.top flush
`;
  const okRes = compileBarocad(okSrc);
  assert.equal(okRes.ok, true, okRes.ok ? '' : okRes.errors.join('; '));
  if (!okRes.ok) return;
  const okEval = evaluateDoc(okRes.doc, 1);
  assert.equal(okEval.ok, true);
  if (!okEval.ok) return;
  const c1Body = okEval.bodies.find((b) => (okRes.doc.bodies?.[b.key]?.name ?? '').startsWith('c1'));
  assert.ok(c1Body, 'expected c1 body');
  assert.ok(Math.abs(c1Body.mesh.bounds.min[2] - 10) < 1e-4, `expected c1 minZ=10, got ${c1Body.mesh.bounds.min[2]}`);

  // Case-insensitive standalone FLUSH and material=flush untouched
  const matOk = compileBarocad(`
material flush base="#94a3b8"
part base:
  box b size=[20, 20, 10] at=[0, 0, 5]
part cap:
  box c size=[10, 10, 4] at=[0, 0, 2]
place base as b1 at=[0, 0, 0]
place cap as c1 on b1.top FLUSH material=flush
`);
  assert.equal(matOk.ok, true, matOk.ok ? '' : matOk.errors.join('; '));

  // Strict rejections preserved
  const rejects: { name: string; src: string; re: RegExp }[] = [
    {
      name: 'flush=false rejected',
      src: 'part b:\n  box x size=[10,10,10]\nplace b as b1\nplace b as b2 on b1.top flush=false',
      re: /flush=false is not supported/,
    },
    {
      name: 'bare flush without on rejected',
      src: 'part b:\n  box x size=[10,10,10]\nplace b as b1 flush',
      re: /flush= requires on/,
    },
    {
      name: 'bare flush combined with gap rejected',
      src: 'part b:\n  box x size=[10,10,10]\nplace b as b1\nplace b as b2 on b1.top flush gap=1',
      re: /cannot combine flush=true with gap=/,
    },
    {
      name: 'duplicate bare flush rejected',
      src: 'part b:\n  box x size=[10,10,10]\nplace b as b1\nplace b as b2 on b1.top flush flush',
      re: /Duplicate "flush"/,
    },
    {
      name: 'bare flush plus flush=true rejected',
      src: 'part b:\n  box x size=[10,10,10]\nplace b as b1\nplace b as b2 on b1.top flush flush=true',
      re: /Duplicate "flush"/,
    },
  ];
  for (const tc of rejects) {
    const r = compileBarocad(tc.src);
    assert.equal(r.ok, false, `expected failure for ${tc.name}`);
    if (!r.ok) assert.match(r.errors.join('; '), tc.re, `unexpected error for ${tc.name}: ${r.errors.join('; ')}`);
  }
});

test('place ... on <target>.top excludes engrave/scale_ticks decal helper bodies from host AABB', () => {
  // Exact minimal repro from #6324 (plus standalone flush)
  const src = `
part plate:
  box b size=[60,40,6] at=[0,0,3]
  engrave b text="OK" depth=0.15 size=6 face=top at=[0,-12] mode=decal

part collar:
  cylinder c r=8 h=6 axis=z at=[0,0,3]

place plate as p at=[0,0,0]
place collar as c1 on p.top flush=true
check max_air_gap <= 0.01
check floating_parts == 0
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  const ev = evaluateDoc(res.doc, 1);
  assert.equal(ev.ok, true);
  if (!ev.ok) return;
  const c1Body = ev.bodies.find((b) => (res.doc.bodies?.[b.key]?.name ?? '').startsWith('c1'));
  assert.ok(c1Body, 'expected c1 body');
  assert.ok(Math.abs(c1Body.mesh.bounds.min[2] - 6) < 1e-4, `expected c1 minZ=6.000 (not 6.070), got ${c1Body.mesh.bounds.min[2]}`);

  // Multi-decal host (both engrave decal and scale_ticks decal)
  const multiSrc = `
part dial_plate:
  cylinder d r=20 h=6 axis=z at=[0,0,3]
  engrave d text="RPM" depth=0.2 size=5 face=top at=[0,-8] mode=decal
  scale_ticks d face=planar count=12 major_every=3 r=16 h=3 width=0.5 depth=0.18 side=top mode=decal

part knob:
  cylinder k r=6 h=8 axis=z at=[0,0,4]

place dial_plate as dp at=[0,0,0]
place knob as k1 on dp.top flush
check max_air_gap <= 0.01
check floating_parts == 0
`;
  const mRes = compileBarocad(multiSrc);
  assert.equal(mRes.ok, true, mRes.ok ? '' : mRes.errors.join('; '));
  if (!mRes.ok) return;
  const mEval = evaluateDoc(mRes.doc, 1);
  assert.equal(mEval.ok, true);
  if (!mEval.ok) return;
  const k1Body = mEval.bodies.find((b) => (mRes.doc.bodies?.[b.key]?.name ?? '').startsWith('k1'));
  assert.ok(k1Body, 'expected k1 body');
  assert.ok(Math.abs(k1Body.mesh.bounds.min[2] - 6) < 1e-4, `expected k1 minZ=6.000, got ${k1Body.mesh.bounds.min[2]}`);

  // Fallback: when a prefix matches ONLY decal bodies (no structural body), still returns decal AABB
  const emitted = new Map([
    ['only_decal.__text_decal_1', { nodeIdx: 0, rootIdx: 0, decalOf: 'other.b' }],
  ]);
  const stubCtx = {
    evaluateTargetSlice: () => ({
      ok: true as const,
      body: {
        mesh: {
          positions: new Float32Array([0, 0, 6, 1, 1, 6.07]),
          bounds: { min: [0, 0, 6], max: [1, 1, 6.07] },
        },
      },
    }),
  } as unknown as Parameters<typeof measureEmittedTargetAabb>[1];
  const fallbackBox = measureEmittedTargetAabb(emitted, stubCtx, 'only_decal');
  assert.ok(fallbackBox !== null, 'expected decal-only fallback AABB');
  assert.ok(Math.abs(fallbackBox.max[2] - 6.07) < 1e-4, `expected fallback maxZ=6.07, got ${fallbackBox.max[2]}`);
});

test('datum: named reference planes & axes in sketch, cutaway, render section, mate, param expr, and adversarial rejections (#6309)', () => {
  // 1. Plane datums (xy, xz, yz) + param expression + axis datum
  const src = `
param deck_h = 35.625
datum deck_plane plane=xy z=deck_h * 2
datum front_plane plane=xz y=-40
datum side_plane plane=yz x=12
datum tube_axis axis=z at=[-65.701, -54.207, 0]

part plate:
  sketch sp on deck_plane
    rect w=20 h=20
  extrude body from sp depth=5

part post:
  sketch fp on front_plane
    rect w=10 h=10
  extrude pbody from fp depth=4

part hub:
  sketch hp on side_plane at=[0, 5, 0]
    rect w=6 h=6
  extrude hbody from hp depth=3

place plate as pl
place post as po
place hub as hu

mate pivot revolute pl po axis=tube_axis
mate slide slider pl hu axis=tube_axis at=[1, 2, 3]

render:
  section deck_plane flip=true
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;

  assert.ok(res.datums, 'expected compiled datums record');
  assert.deepEqual(res.datums.deck_plane, {
    kind: 'plane',
    name: 'deck_plane',
    plane: 'xy',
    offset: 71.25,
    origin: [0, 0, 71.25],
    normal: [0, 0, 1],
    xAxis: [1, 0, 0],
  });
  assert.deepEqual(res.datums.front_plane, {
    kind: 'plane',
    name: 'front_plane',
    plane: 'xz',
    offset: -40,
    origin: [0, -40, 0],
    normal: [0, -1, 0],
    xAxis: [1, 0, 0],
  });
  assert.deepEqual(res.datums.side_plane, {
    kind: 'plane',
    name: 'side_plane',
    plane: 'yz',
    offset: 12,
    origin: [12, 0, 0],
    normal: [1, 0, 0],
    xAxis: [0, 1, 0],
  });
  assert.deepEqual(res.datums.tube_axis, {
    kind: 'axis',
    name: 'tube_axis',
    axis: 'z',
    at: [-65.701, -54.207, 0],
  });

  // Verify sketch on datum positions match exact right-handed planeFor offsets
  const ev = res.evalResult;
  assert.ok(ev && ev.ok);
  const plBody = ev.bodies.find((b) => (res.doc.bodies?.[b.key]?.name ?? '').startsWith('pl'));
  assert.ok(plBody, 'expected pl body');
  assert.ok(Math.abs(plBody.mesh.bounds.min[2] - 71.25) < 1e-4, `pl minZ=${plBody.mesh.bounds.min[2]}`);
  assert.ok(Math.abs(plBody.mesh.bounds.max[2] - 76.25) < 1e-4, `pl maxZ=${plBody.mesh.bounds.max[2]}`);

  const poBody = ev.bodies.find((b) => (res.doc.bodies?.[b.key]?.name ?? '').startsWith('po'));
  assert.ok(poBody, 'expected po body');
  // planeFor('xz') normal is [0, -1, 0], so extrude depth=4 goes from y=-40 to y=-44
  assert.ok(Math.abs(poBody.mesh.bounds.max[1] - (-40)) < 1e-4, `po maxY=${poBody.mesh.bounds.max[1]}`);
  assert.ok(Math.abs(poBody.mesh.bounds.min[1] - (-44)) < 1e-4, `po minY=${poBody.mesh.bounds.min[1]}`);

  const huBody = ev.bodies.find((b) => (res.doc.bodies?.[b.key]?.name ?? '').startsWith('hu'));
  assert.ok(huBody, 'expected hu body');
  assert.ok(Math.abs(huBody.mesh.bounds.min[0] - 12) < 1e-4, `hu minX=${huBody.mesh.bounds.min[0]}`);
  assert.ok(Math.abs(huBody.mesh.bounds.max[0] - 15) < 1e-4, `hu maxX=${huBody.mesh.bounds.max[0]}`);
  assert.ok(Math.abs((huBody.mesh.bounds.min[1] + huBody.mesh.bounds.max[1]) * 0.5 - 5) < 1e-4, 'hu y center=5');

  // Verify render section resolved plane datum
  assert.deepEqual(res.render?.section, { axis: 'z', offset: 71.25, flip: true });

  // Verify mates resolved axis datum (default at & explicit override)
  const pivot = res.mates.find((m) => m.id === 'pivot');
  assert.ok(pivot);
  assert.equal(pivot.axis, 'z');
  assert.deepEqual(pivot.at, [-65.701, -54.207, 0]);
  const slide = res.mates.find((m) => m.id === 'slide');
  assert.ok(slide);
  assert.equal(slide.axis, 'z');
  assert.deepEqual(slide.at, [1, 2, 3]);

  // 2. Cutaway referencing plane datum
  const cutSrc = `
datum cut_mid plane=xy z=10
box blk size=[20, 20, 20] at=[0, 0, 10]
cutaway plane=cut_mid keep=positive
`;
  const cutRes = compileBarocad(cutSrc);
  assert.equal(cutRes.ok, true, cutRes.ok ? '' : cutRes.errors.join('; '));
  if (cutRes.ok && cutRes.evalResult?.ok) {
    const blk = cutRes.evalResult.bodies[0];
    assert.ok(Math.abs(blk.mesh.bounds.min[2] - 10) < 1e-3, `cutaway minZ=${blk.mesh.bounds.min[2]}`);
    assert.ok(Math.abs(blk.mesh.bounds.max[2] - 20) < 1e-3, `cutaway maxZ=${blk.mesh.bounds.max[2]}`);
  }

  // 3. Adversarial rejections
  const rejectCases: readonly [string, string, RegExp][] = [
    ['duplicate datum', 'datum d1 plane=xy z=1\ndatum d1 plane=xy z=2\nbox b size=[10,10,10]', /Duplicate datum/i],
    ['invalid ident', 'datum 123bad plane=xy\nbox b size=[10,10,10]', /Invalid datum name/i],
    ['__proto__ key', 'datum __proto__ plane=xy z=1\nbox b size=[10,10,10]', /reserved/i],
    ['constructor key', 'datum constructor plane=xy z=1\nbox b size=[10,10,10]', /reserved/i],
    ['built-in xy shadow', 'datum xy plane=xy z=1\nbox b size=[10,10,10]', /reserved/i],
    ['wrong-axis offset', 'datum d1 plane=xy x=10\nbox b size=[10,10,10]', /expects optional offset "z="/i],
    ['non-finite plane offset', 'datum d1 plane=xy z=NaN\nbox b size=[10,10,10]', /finite/i],
    ['non-finite axis at', 'datum a1 axis=z at=[1, Infinity, 0]\nbox b size=[10,10,10]', /finite/i],
    ['axis missing at', 'datum a1 axis=z\nbox b size=[10,10,10]', /requires at=/i],
    ['both plane and axis', 'datum d1 plane=xy axis=z at=[0,0,0]\nbox b size=[10,10,10]', /cannot combine/i],
    ['plane datum in mate axis', 'datum p1 plane=xy z=5\nbox a size=[10,10,10]\nbox b size=[10,10,10] at=[10,0,0]\nmate m revolute a b axis=p1', /requires an axis datum/i],
    ['axis datum in sketch on', 'datum a1 axis=z at=[0,0,0]\nsketch s on a1\n  rect w=10 h=10\nextrude b from s depth=5', /requires a plane datum/i],
    ['axis datum in cutaway', 'datum a1 axis=z at=[0,0,0]\nbox b size=[10,10,10]\ncutaway plane=a1', /requires a plane datum/i],
    ['axis datum in render section', 'datum a1 axis=z at=[0,0,0]\nbox b size=[10,10,10]\nrender:\n  section a1', /requires a plane datum/i],
    ['cutaway datum + offset conflict', 'datum p1 plane=xy z=5\nbox b size=[10,10,10]\ncutaway plane=p1 offset=2', /cannot also specify offset=/i],
    ['render section datum + offset conflict', 'datum p1 plane=xy z=5\nbox b size=[10,10,10]\nrender:\n  section p1 offset=2', /cannot also specify offset=/i],
    ['indented datum in part', 'part p:\n  datum d1 plane=xy z=5\n  box b size=[10,10,10]\nplace p as p1', /datum|Unknown|Unrecognized/i],
  ];
  for (const [label, badSrc, pattern] of rejectCases) {
    const r = compileBarocad(badSrc);
    assert.equal(r.ok, false, `expected failure for ${label}`);
    if (!r.ok) {
      assert.match(r.errors.join(' | '), pattern, `${label}: ${r.errors.join(' | ')}`);
    }
  }
});

test('analyzeBarocadAssemblyClearance excludes non-structural mode=decal bodies from interference and coplanar overlaps (#6341)', () => {
  // Exact minimal repro from #6341: emboss mode=decal on host top + child placed flush on host.top
  const textDecalSrc = `
part base:
  box b1 size=[40, 30, 10] at=[0, 0, 5]
  emboss b1 text="A" size=8 depth=0.3 face=top mode=decal
part cap:
  box b2 size=[16, 12, 8]
place cap on base.top flush
check min_z == 0
check floating_parts == 0
`;
  const textRes = compileBarocad(textDecalSrc);
  assert.equal(textRes.ok, true, textRes.ok ? '' : textRes.errors.join('; '));
  if (!textRes.ok) return;
  const textClr = analyzeBarocadAssemblyClearance(textRes);
  assert.equal(textClr.hasInterference, false, `unexpected interference: ${JSON.stringify(textClr.overlappingPairs)}`);
  assert.equal(textClr.overlappingPairs.length, 0);
  assert.equal(textClr.volumetricInterferenceCount, 0);
  assert.equal(textClr.coplanarOverlaps?.length ?? 0, 0, `unexpected coplanar overlaps: ${JSON.stringify(textClr.coplanarOverlaps)}`);

  // Scale ticks mode=decal on host top + child placed flush on host.top
  const ticksDecalSrc = `
part dial_base:
  cylinder d1 r=20 h=10 axis=z at=[0, 0, 5]
  scale_ticks d1 face=planar count=12 major_every=3 r=15 h=3 width=0.5 depth=0.25 side=top mode=decal
part cap:
  cylinder c1 r=18 h=6 axis=z at=[0, 0, 3]
place cap on dial_base.top flush
check min_z == 0
check floating_parts == 0
`;
  const ticksRes = compileBarocad(ticksDecalSrc);
  assert.equal(ticksRes.ok, true, ticksRes.ok ? '' : ticksRes.errors.join('; '));
  if (!ticksRes.ok) return;
  const ticksClr = analyzeBarocadAssemblyClearance(ticksRes);
  assert.equal(ticksClr.hasInterference, false, `unexpected scale_ticks interference: ${JSON.stringify(ticksClr.overlappingPairs)}`);
  assert.equal(ticksClr.overlappingPairs.length, 0);
  assert.equal(ticksClr.coplanarOverlaps?.length ?? 0, 0, `unexpected scale_ticks coplanar overlaps: ${JSON.stringify(ticksClr.coplanarOverlaps)}`);

  // Real interference between two structural bodies MUST still be caught (even when host has a decal)
  const realOverlapSrc = `
part base:
  box b1 size=[40, 30, 10] at=[0, 0, 5]
  emboss b1 text="A" size=8 depth=0.3 face=top mode=decal
part cap:
  box b2 size=[16, 12, 8] at=[0, 0, 12]
`;
  const overlapRes = compileBarocad(realOverlapSrc);
  assert.equal(overlapRes.ok, true, overlapRes.ok ? '' : overlapRes.errors.join('; '));
  if (!overlapRes.ok) return;
  const overlapClr = analyzeBarocadAssemblyClearance(overlapRes);
  assert.equal(overlapClr.hasInterference, true, 'real structural interference must still be detected');
  assert.equal(overlapClr.overlappingPairs.length, 1);
  assert.equal(overlapClr.volumetricInterferenceCount, 1);
  // Exact overlap: 16 * 12 * (10 - 8) = 384 mm^3
  assert.ok(Math.abs(overlapClr.overlappingPairs[0].interferenceVolumeMm3 - 384) < 1e-2, `expected 384 mm³, got ${overlapClr.overlappingPairs[0].interferenceVolumeMm3}`);
});

test('check floating_parts treats independent grounded subassemblies as grounded (#6357)', () => {
  // 1. Exact #6357 repro: two independent stools both grounded at z=0 -> floating_parts == 0
  const twoGroundedSrc = `
part leg:
  cylinder l r=4 h=20 anchor=base
part top_plate:
  box t size=[50,50,6] anchor=base

subassembly stool:
  place top_plate as tp at=[0,0,20]
  repeat 4 circular axis=z span=360 center=[0,0,0]:
    place leg as lg at=[18,0,0]

place stool as st1 at=[0,0,0]
place stool as st2 at=[80,0,0]
check floating_parts == 0
`;
  const groundedRes = compileBarocad(twoGroundedSrc);
  assert.equal(groundedRes.ok, true, groundedRes.ok ? '' : groundedRes.errors.join('; '));
  if (groundedRes.ok) {
    assert.equal(groundedRes.checks.length, 1);
    assert.equal(groundedRes.checks[0].lhs, 0, JSON.stringify(groundedRes.checks[0]));
    assert.equal(groundedRes.checks[0].passed, true, JSON.stringify(groundedRes.checks[0]));
  }

  // 2. Second stool hovering at z=10 -> all 5 parts of st2 are counted as floating
  const oneHoveringSrc = `
part leg:
  cylinder l r=4 h=20 anchor=base
part top_plate:
  box t size=[50,50,6] anchor=base

subassembly stool:
  place top_plate as tp at=[0,0,20]
  repeat 4 circular axis=z span=360 center=[0,0,0]:
    place leg as lg at=[18,0,0]

place stool as st1 at=[0,0,0]
place stool as st2 at=[80,0,10]
check floating_parts == 5
`;
  const hoverRes = compileBarocad(oneHoveringSrc);
  assert.equal(hoverRes.ok, true, hoverRes.ok ? '' : hoverRes.errors.join('; '));
  if (hoverRes.ok) {
    assert.equal(hoverRes.checks.length, 1);
    assert.equal(hoverRes.checks[0].lhs, 5, JSON.stringify(hoverRes.checks[0]));
    assert.equal(hoverRes.checks[0].passed, true, JSON.stringify(hoverRes.checks[0]));
  }

  // 3. Single hovering body (min_z = 10) -> floating_parts == 1
  const singleHoverSrc = `
box solo size=[20, 20, 10] anchor=base at=[0, 0, 10]
check floating_parts == 1
`;
  const singleHoverRes = compileBarocad(singleHoverSrc);
  assert.equal(singleHoverRes.ok, true, singleHoverRes.ok ? '' : singleHoverRes.errors.join('; '));
  if (singleHoverRes.ok) {
    assert.equal(singleHoverRes.checks.length, 1);
    assert.equal(singleHoverRes.checks[0].lhs, 1, JSON.stringify(singleHoverRes.checks[0]));
    assert.equal(singleHoverRes.checks[0].passed, true, JSON.stringify(singleHoverRes.checks[0]));
    const clr = analyzeBarocadAssemblyClearance(singleHoverRes);
    assert.equal(clr.floatingCount, singleHoverRes.checks[0].lhs, 'floatingCount must match check floating_parts on single hovering body');
  }
});

test('#6445 analyzeBarocadAssemblyClearance.floatingCount matches check floating_parts across grounded, mixed, and hovering assemblies', () => {
  const cases: readonly { label: string; src: string; expectedFloating: number }[] = [
    {
      label: 'single-grounded',
      src: 'box a size=[20,20,10] anchor=base at=[0,0,0]\ncheck floating_parts == 0',
      expectedFloating: 0,
    },
    {
      label: 'grounded-plus-touching-stack',
      src: 'box a size=[20,20,10] anchor=base at=[0,0,0]\nbox b size=[12,12,10] anchor=base at=[0,0,10]\ncheck floating_parts == 0',
      expectedFloating: 0,
    },
    {
      label: 'grounded-plus-independent-plus-one-floating',
      src: [
        'box a size=[20,20,10] anchor=base at=[0,0,0]',
        'box b size=[20,20,10] anchor=base at=[50,0,0]',
        'box c size=[10,10,10] anchor=base at=[100,0,8]',
        'check floating_parts == 1',
      ].join('\n'),
      expectedFloating: 1,
    },
    {
      label: 'all-hovering-2body',
      src: [
        'box a size=[20,20,10] anchor=base at=[0,0,5]',
        'box b size=[10,10,10] anchor=base at=[40,0,12]',
        'check floating_parts == 2',
      ].join('\n'),
      expectedFloating: 2,
    },
  ];
  for (const tc of cases) {
    const res = compileBarocad(tc.src, `issue-6445-${tc.label}`, { strictChecks: false });
    assert.equal(res.ok, true, `${tc.label}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.checks.length, 1, `${tc.label}: expected 1 check`);
    assert.equal(res.checks[0].lhs, tc.expectedFloating, `${tc.label}: check floating_parts mismatch`);
    const clr = analyzeBarocadAssemblyClearance(res);
    assert.equal(clr.floatingCount, tc.expectedFloating, `${tc.label}: analyzeBarocadAssemblyClearance.floatingCount mismatch`);
    assert.equal(clr.floatingCount, res.checks[0].lhs, `${tc.label}: oracle parity failed`);
    assert.equal(typeof clr.maxAirGapMm, 'number');
    assert.ok(Number.isFinite(clr.maxAirGapMm) && clr.maxAirGapMm >= 0);
  }
});

test('cutaway quadrant round-trip preserves clipped decal geometry, topology, and excluded host decals (#6363)', () => {
  const cases: readonly { name: string; src: string; expectedBodies: number; maxVolRelErr: number }[] = [
    {
      name: 'scale_ticks_curved_cutaway',
      src: [
        'box dial_base size=[60, 60, 10] at=[0, 0, 0]',
        'cylinder dial_ring r=25 h=12 at=[0, 0, 10]',
        'scale_ticks dial_ring count=12 r=25 face=curved',
        'box opt_barrel size=[10, 10, 40] at=[50, 50, 0]',
        'cutaway quadrant=[+x, -y] offset=[0, 0] exclude=[opt_barrel]',
      ].join('\n'),
      expectedBodies: 4,
      maxVolRelErr: 1e-6,
    },
    {
      name: 'scale_ticks_planar_cutaway',
      src: [
        'cylinder dial r=25 h=10 axis=z at=[0, 0, 0]',
        'scale_ticks dial face=planar side=top r=20 count=12 major_every=3',
        'box opt_barrel size=[10, 10, 40] at=[50, 50, 0]',
        'cutaway quadrant=[+x, -y] offset=[0, 0] exclude=[opt_barrel]',
      ].join('\n'),
      expectedBodies: 3,
      maxVolRelErr: 1e-6,
    },
    {
      name: 'scale_ticks_labels_cutaway',
      src: [
        'cylinder dial r=25 h=10 axis=z at=[0, 0, 0]',
        'scale_ticks dial face=curved count=12 major_every=3 labels=deg label_every=3',
        'box opt_barrel size=[10, 10, 40] at=[50, 50, 0]',
        'cutaway quadrant=[+x, -y] offset=[0, 0] exclude=[opt_barrel]',
      ].join('\n'),
      expectedBodies: 3,
      maxVolRelErr: 1e-6,
    },
    {
      name: 'text_decal_top_cutaway',
      src: [
        'box plate size=[60, 60, 10] at=[0, 0, 0]',
        'emboss plate text="BAROCAD" depth=0.5 size=8 face=top mode=decal',
        'box opt_barrel size=[10, 10, 40] at=[50, 50, 0]',
        'cutaway quadrant=[+x, -y] offset=[0, 0] exclude=[opt_barrel]',
      ].join('\n'),
      expectedBodies: 3,
      maxVolRelErr: 1e-5,
    },
    {
      name: 'text_decal_curved_cutaway',
      src: [
        'cylinder barrel r=25 h=30 axis=z at=[0, 0, 0]',
        'emboss barrel text="12345" depth=0.3 size=6 face=curved mode=decal',
        'box opt_barrel size=[10, 10, 40] at=[50, 50, 0]',
        'cutaway quadrant=[+x, -y] offset=[0, 0] exclude=[opt_barrel]',
      ].join('\n'),
      expectedBodies: 3,
      maxVolRelErr: 1e-5,
    },
    {
      name: 'revolve_pattern_subtract_cutaway',
      src: [
        'sketch fl_sk on xz:',
        '  polygon [[10, 0], [30, 0], [30, 8], [18, 8], [18, 25], [10, 25]]',
        'revolve flange from fl_sk axis=z angle=360',
        'fillet flange r=1.5 edges=all',
        'cylinder pin r=3 h=30 at=[24, 0, -2]',
        'pattern pins from pin circular count=6 axis=z angle=360',
        'subtract flange pins as flange_drilled',
        'transform flange_drilled rot=[90, 0, 0] at=[0, 0, 30]',
        'box opt_barrel size=[10, 10, 10] at=[30, -30, 0]',
        'cutaway quadrant=[+x, -y] offset=[0, 0] exclude=[opt_barrel]',
      ].join('\n'),
      expectedBodies: 2,
      maxVolRelErr: 1e-6,
    },
  ];

  for (const tc of cases) {
    const rep = verifyBarocadScript(tc.src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rep.ok, true, `${tc.name}: verify failed: ${rep.errors.join('; ')}`);
    assert.equal(rep.bodyCount, tc.expectedBodies, `${tc.name}: bodyCount mismatch`);
    assert.ok(
      rep.roundTripVolRelErr !== null && rep.roundTripVolRelErr <= tc.maxVolRelErr,
      `${tc.name}: expected roundTripVolRelErr <= ${tc.maxVolRelErr}, got ${rep.roundTripVolRelErr}`,
    );
  }

  // Excluded host decals must stay intact (not sliced by cutaway) and preserve high-level emission.
  const exclSrc = [
    'cylinder opt_barrel r=25 h=12 axis=z at=[0, 0, 10]',
    'scale_ticks opt_barrel count=12 r=25 face=curved',
    'box other size=[60, 60, 10] at=[0, 0, -5]',
    'cutaway quadrant=[+x, -y] offset=[0, 0] exclude=[opt_barrel]',
  ].join('\n');
  const exclCompiled = compileBarocad(exclSrc);
  assert.equal(exclCompiled.ok, true, exclCompiled.ok ? '' : exclCompiled.errors.join('; '));
  if (exclCompiled.ok) {
    const exclDsl = decompileStudioDocToBarocad(exclCompiled.doc);
    assert.match(exclDsl, /^scale_ticks opt_barrel /m, `expected excluded host scale_ticks preserved:\n${exclDsl}`);
    const exclRep = verifyBarocadScript(exclSrc, { strictBrep: true, checkRoundTrip: true, compiled: exclCompiled });
    assert.equal(exclRep.ok, true, `excluded_host_decal: verify failed: ${exclRep.errors.join('; ')}`);
    assert.equal(exclRep.bodyCount, 3);
    assert.ok(
      exclRep.roundTripVolRelErr !== null && exclRep.roundTripVolRelErr <= 1e-6,
      `excluded_host_decal: expected roundTripVolRelErr <= 1e-6, got ${exclRep.roundTripVolRelErr}`,
    );
  }
});

test('#6457 cutaway quadrant suppresses fully-culled belt pulley without missing doc.bodies metadata', () => {
  const src = [
    'box base size=[200, 140, 10] anchor=base at=[0, 0, -10]',
    'part belt_drive:',
    '  pulley p1 type=timing pitch=5 offset=0.57 groove=[[-1.5, 0], [-0.8, 1.8], [0.8, 1.8], [1.5, 0]] teeth=16 w=10 bore=6 at=[-40, 20, 0]',
    '  pulley p2 type=timing pitch=5 offset=0.57 groove=[[-1.5, 0], [-0.8, 1.8], [0.8, 1.8], [1.5, 0]] teeth=16 w=10 bore=6 at=[40, -25, 0]',
    '  belt b1 wheels=[p1, p2]',
    'place belt_drive as bd1',
    'cutaway quadrant=[+x, -y] offset=[0, 0]',
  ].join('\n');
  const compiled = compileBarocad(src, 'issue-6457', { strictChecks: false });
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;
  const docBodyKeys = new Set(Object.keys(compiled.doc.bodies ?? {}));
  assert.equal(compiled.evalResult?.ok, true);
  if (compiled.evalResult?.ok) {
    for (const b of compiled.evalResult.bodies) {
      assert.equal(docBodyKeys.has(b.key), true, `missing doc.bodies metadata for "${b.key}"`);
    }
    assert.equal(compiled.evalResult.bodies.length, 3, 'expected base + p1 + cut belt (p2 culled)');
  }
  const rep = verifyBarocadScript(src, { strictBrep: true, compiled });
  assert.equal(rep.ok, true, rep.errors.join('; '));
});

test('mirror across declared plane datums supports xy/xz/yz offsets, variant overrides, and rejects invalid usages (#6370)', () => {
  // Exact non-zero offsets on yz, xz, xy plane datums
  const cases = [
    {
      name: 'yz_offset',
      src: [
        'param off = 25',
        'datum mid_x plane=yz x=off',
        'box a size=[10, 8, 6] at=[5, 2, 1]',
        'mirror b from a across mid_x keep=false',
      ].join('\n'),
      // a center: [5, 2, 1]; reflect across x=25 => x' = 2*25 - 5 = 45
      expectedCenter: [45, 2, 1] as const,
      expectedOrigin: [25, 0, 0] as const,
      expectedNormal: [1, 0, 0] as const,
    },
    {
      name: 'xz_offset',
      src: [
        'datum mid_y plane=xz y=-15',
        'box a size=[10, 8, 6] at=[5, 2, 1]',
        'mirror b from a across mid_y keep=false',
      ].join('\n'),
      // a center: [5, 2, 1]; reflect across y=-15 => y' = 2*(-15) - 2 = -32
      expectedCenter: [5, -32, 1] as const,
      expectedOrigin: [0, -15, 0] as const,
      expectedNormal: [0, 1, 0] as const,
    },
    {
      name: 'xy_offset',
      src: [
        'datum mid_z plane=xy z=40',
        'box a size=[10, 8, 6] at=[5, 2, 1]',
        'mirror b from a across mid_z keep=false',
      ].join('\n'),
      // a center: [5, 2, 1]; reflect across z=40 => z' = 2*40 - 1 = 79
      expectedCenter: [5, 2, 79] as const,
      expectedOrigin: [0, 0, 40] as const,
      expectedNormal: [0, 0, 1] as const,
    },
  ];

  for (const tc of cases) {
    const res = compileBarocad(tc.src);
    assert.equal(res.ok, true, `${tc.name}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    const mirrorNode = res.doc.nodes.find((n) => n.kind === 'mirror');
    assert.ok(mirrorNode && mirrorNode.kind === 'mirror', `${tc.name}: missing mirror node`);
    assert.deepEqual(mirrorNode.plane, {
      origin: [...tc.expectedOrigin],
      normal: [...tc.expectedNormal],
    }, `${tc.name}: mirror node plane mismatch`);

    const ev = evaluateDoc(res.doc, 1);
    assert.equal(ev.ok, true, `${tc.name}: evaluateDoc failed`);
    if (!ev.ok) continue;
    assert.equal(ev.bodies.length, 1, `${tc.name}: expected 1 reflected body`);
    const vol = ev.bodies[0].volume ?? 0;
    assert.ok(Math.abs(vol - 480) < 1e-3, `${tc.name}: expected volume 480, got ${vol}`);
    const bb = ev.bodies[0].mesh.bounds;
    assert.ok(bb, `${tc.name}: missing bounding box`);
    const center = [
      (bb.min[0] + bb.max[0]) / 2,
      (bb.min[1] + bb.max[1]) / 2,
      (bb.min[2] + bb.max[2]) / 2,
    ];
    for (let i = 0; i < 3; i++) {
      assert.ok(
        Math.abs(center[i] - tc.expectedCenter[i]) < 1e-4,
        `${tc.name}: axis ${i} center expected ${tc.expectedCenter[i]}, got ${center[i]}`,
      );
    }
  }

  // Zero-offset datum preserves canonical string plane & built-in plane remains untouched
  const zeroRes = compileBarocad([
    'datum mid_x plane=yz',
    'box a size=[10, 8, 6] at=[15, 0, 0]',
    'mirror b from a across mid_x keep=false',
  ].join('\n'));
  assert.equal(zeroRes.ok, true, zeroRes.ok ? '' : zeroRes.errors.join('; '));
  if (zeroRes.ok) {
    const mirrorNode = zeroRes.doc.nodes.find((n) => n.kind === 'mirror');
    assert.ok(mirrorNode && mirrorNode.kind === 'mirror');
    assert.equal(mirrorNode.plane, 'yz');
  }

  // Variant override updates datum offset used by mirror
  const varSrc = [
    'param off = 20',
    'variant wide:',
    '  param off = 50',
    'datum mid_x plane=yz x=off',
    'box a size=[10, 8, 6] at=[5, 0, 0]',
    'mirror b from a across mid_x keep=false',
  ].join('\n');
  const varRes = compileBarocad(varSrc, undefined, { variant: 'wide' });
  assert.equal(varRes.ok, true, varRes.ok ? '' : varRes.errors.join('; '));
  if (varRes.ok) {
    const mirrorNode = varRes.doc.nodes.find((n) => n.kind === 'mirror');
    assert.ok(mirrorNode && mirrorNode.kind === 'mirror');
    assert.deepEqual(mirrorNode.plane, { origin: [50, 0, 0], normal: [1, 0, 0] });
    const ev = evaluateDoc(varRes.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const bb = ev.bodies[0].mesh.bounds;
      // reflect x=5 across x=50 => x' = 95
      const cx = (bb.min[0] + bb.max[0]) / 2;
      assert.ok(Math.abs(cx - 95) < 1e-4, `expected variant center x=95, got ${cx}`);
    }
  }

  // Mirror across plane datum inside part: template
  const partRes = compileBarocad([
    'datum sym_x plane=yz x=30',
    'part bracket:',
    '  box leg size=[8, 8, 8] at=[10, 0, 0]',
    '  mirror leg_m from leg across sym_x keep=false',
    'place bracket',
  ].join('\n'));
  assert.equal(partRes.ok, true, partRes.ok ? '' : partRes.errors.join('; '));
  if (partRes.ok) {
    const ev = evaluateDoc(partRes.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const bb = ev.bodies[0].mesh.bounds;
      // reflect x=10 across x=30 => x' = 50
      const cx = (bb.min[0] + bb.max[0]) / 2;
      assert.ok(Math.abs(cx - 50) < 1e-4, `expected part mirror center x=50, got ${cx}`);
    }
  }

  // Reject axis datum in mirror across
  const axisErr = compileBarocad([
    'datum hinge_axis axis=z at=[10, 0, 0]',
    'box a size=[10, 8, 6] at=[5, 0, 0]',
    'mirror b from a across hinge_axis',
  ].join('\n'));
  assert.equal(axisErr.ok, false);
  if (!axisErr.ok) {
    assert.match(axisErr.errors.join('\n'), /requires a plane datum, got axis datum/i);
  }

  // Reject conflicting offset= alongside plane datum
  const conflictErr = compileBarocad([
    'datum mid_x plane=yz x=25',
    'box a size=[10, 8, 6] at=[5, 0, 0]',
    'mirror b from a across mid_x offset=10',
  ].join('\n'));
  assert.equal(conflictErr.ok, false);
  if (!conflictErr.ok) {
    assert.match(conflictErr.errors.join('\n'), /cannot also specify offset=/i);
  }

  // Reject non-finite offset on direct mirror
  const nonFiniteErr = compileBarocad([
    'box a size=[10, 8, 6] at=[5, 0, 0]',
    'mirror b from a across yz offset=NaN',
  ].join('\n'));
  assert.equal(nonFiniteErr.ok, false);
  if (!nonFiniteErr.ok) {
    assert.match(nonFiniteErr.errors.join('\n'), /finite|NaN|Unknown|offset/i);
  }
});

test('variant suppress and override material= work end-to-end with strict validation (#6383)', () => {
  const src = [
    'material alu_raw base="#cbd5e1" metalness=0.85 roughness=0.25',
    'material abs_black base="#18181b" metalness=0.05 roughness=0.55',
    'material titanium_satin base="#9ca3af" metalness=0.9 roughness=0.3',
    'param H = 24',
    'box housing size=[40, 30, H] material=alu_raw',
    'box heatsink size=[20, 20, 6] at=[0, 0, H/2 + 3] material=alu_raw',
    'box badge size=[10, 4, 1] at=[0, 15, 0] material=alu_raw',
    'variant lite:',
    '  param H = 20',
    '  suppress heatsink, badge',
    '  override housing material=abs_black',
    'variant pro:',
    '  param H = 28',
    '  override housing material=titanium_satin',
  ].join('\n');

  // Default variant is unaffected: all 3 bodies present with H=24 and alu_raw
  const baseRes = compileBarocad(src);
  assert.equal(baseRes.ok, true, baseRes.ok ? '' : baseRes.errors.join('; '));
  if (baseRes.ok) {
    assert.deepEqual(baseRes.variants, ['lite', 'pro']);
    assert.equal(baseRes.evaluatedBodyCount, 3);
    const ev = evaluateDoc(baseRes.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const housing = ev.bodies.find((b) => baseRes.doc.bodies?.[b.key]?.name === 'housing');
      assert.ok(housing);
      const height = housing.mesh.bounds.max[2] - housing.mesh.bounds.min[2];
      assert.ok(Math.abs(height - 24) < 1e-4, `expected base H=24, got ${height}`);
      assert.equal(baseRes.render?.bodyAppearances?.[housing.key]?.color, '#cbd5e1');
    }
  }

  // variant lite: H=20, heatsink & badge suppressed (1 body left), housing overridden to abs_black
  const liteRes = compileBarocad(src, undefined, { variant: 'lite' });
  assert.equal(liteRes.ok, true, liteRes.ok ? '' : liteRes.errors.join('; '));
  if (liteRes.ok) {
    assert.equal(liteRes.evaluatedBodyCount, 1);
    const ev = evaluateDoc(liteRes.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const housing = ev.bodies[0];
      assert.equal(liteRes.doc.bodies?.[housing.key]?.name, 'housing');
      const height = housing.mesh.bounds.max[2] - housing.mesh.bounds.min[2];
      assert.ok(Math.abs(height - 20) < 1e-4, `expected lite H=20, got ${height}`);
      assert.equal(liteRes.render?.bodyAppearances?.[housing.key]?.color, '#18181b');
    }
  }

  // variant pro: H=28, all 3 bodies kept, housing overridden to titanium_satin
  const proRes = compileBarocad(src, undefined, { variant: 'pro' });
  assert.equal(proRes.ok, true, proRes.ok ? '' : proRes.errors.join('; '));
  if (proRes.ok) {
    assert.equal(proRes.evaluatedBodyCount, 3);
    const ev = evaluateDoc(proRes.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const housing = ev.bodies.find((b) => proRes.doc.bodies?.[b.key]?.name === 'housing');
      assert.ok(housing);
      const height = housing.mesh.bounds.max[2] - housing.mesh.bounds.min[2];
      assert.ok(Math.abs(height - 28) < 1e-4, `expected pro H=28, got ${height}`);
      assert.equal(proRes.render?.bodyAppearances?.[housing.key]?.color, '#9ca3af');
    }
  }

  // Validation / refusal cases
  const emptySuppress = compileBarocad([
    'box housing size=[10, 10, 10]',
    'variant v:',
    '  suppress',
  ].join('\n'));
  assert.equal(emptySuppress.ok, false);
  if (!emptySuppress.ok) assert.match(emptySuppress.errors[0], /Empty suppress list/i);

  const badSuppressIdent = compileBarocad([
    'box housing size=[10, 10, 10]',
    'variant v:',
    '  suppress 123bad',
  ].join('\n'));
  assert.equal(badSuppressIdent.ok, false);
  if (!badSuppressIdent.ok) assert.match(badSuppressIdent.errors[0], /Invalid suppress target/i);

  const dupSuppress = compileBarocad([
    'box housing size=[10, 10, 10]',
    'variant v:',
    '  suppress housing, housing',
  ].join('\n'));
  assert.equal(dupSuppress.ok, false);
  if (!dupSuppress.ok) assert.match(dupSuppress.errors[0], /Duplicate suppress target/i);

  const unknownSuppress = compileBarocad([
    'box housing size=[10, 10, 10]',
    'variant v:',
    '  suppress ghost',
  ].join('\n'), undefined, { variant: 'v' });
  assert.equal(unknownSuppress.ok, false);
  if (!unknownSuppress.ok) assert.match(unknownSuppress.errors[0], /suppresses unknown target "ghost"/i);

  const badOverrideKey = compileBarocad([
    'box housing size=[10, 10, 10]',
    'variant v:',
    '  override housing color="#fff"',
  ].join('\n'));
  assert.equal(badOverrideKey.ok, false);
  if (!badOverrideKey.ok) assert.match(badOverrideKey.errors[0], /Unsupported override key "color"/i);

  const badOverrideSyntax = compileBarocad([
    'box housing size=[10, 10, 10]',
    'variant v:',
    '  override housing',
  ].join('\n'));
  assert.equal(badOverrideSyntax.ok, false);
  if (!badOverrideSyntax.ok) assert.match(badOverrideSyntax.errors[0], /Invalid override/i);

  const unknownOverride = compileBarocad([
    'box housing size=[10, 10, 10]',
    'variant v:',
    '  override ghost material=abs_black',
  ].join('\n'), undefined, { variant: 'v' });
  assert.equal(unknownOverride.ok, false);
  if (!unknownOverride.ok) assert.match(unknownOverride.errors[0], /overrides unknown target "ghost"/i);

  const conflictSuppressOverride = compileBarocad([
    'material abs_black base="#18181b"',
    'box housing size=[10, 10, 10]',
    'variant v:',
    '  suppress housing',
    '  override housing material=abs_black',
  ].join('\n'), undefined, { variant: 'v' });
  assert.equal(conflictSuppressOverride.ok, false);
  if (!conflictSuppressOverride.ok) assert.match(conflictSuppressOverride.errors[0], /cannot override material on suppressed target "housing"/i);

  // Prototype-key safety on suppress / override targets
  for (const protoKey of ['__proto__', 'constructor', 'toString']) {
    const protoRes = compileBarocad([
      'box housing size=[10, 10, 10]',
      'variant v:',
      `  suppress ${protoKey}`,
    ].join('\n'), undefined, { variant: 'v' });
    assert.equal(protoRes.ok, false);
    if (!protoRes.ok) {
      assert.match(protoRes.errors[0], new RegExp(`suppresses unknown target "${protoKey}"`));
    }
  }

  // Unit check: line-level suppress & override on `part <id>:` headers and `place ... as <alias>` statements
  const errs: string[] = [];
  const extracted = extractVariantBlocks([
    { lineNo: 1, indent: 0, text: 'part housing material=alu_raw:' },
    { lineNo: 2, indent: 2, text: 'box h size=[10, 10, 10]' },
    { lineNo: 3, indent: 0, text: 'part heatsink:' },
    { lineNo: 4, indent: 2, text: 'box f size=[4, 4, 4]' },
    { lineNo: 5, indent: 0, text: 'place heatsink as hs_top at=[0, 0, 10]' },
    { lineNo: 6, indent: 0, text: 'place housing as case_main at=[0, 0, 0]' },
    { lineNo: 7, indent: 0, text: 'variant lite:' },
    { lineNo: 8, indent: 2, text: 'suppress hs_top' },
    { lineNo: 9, indent: 2, text: 'override housing material=abs_black' },
    { lineNo: 10, indent: 2, text: 'override case_main material=titanium_satin' },
  ], errs);
  assert.deepEqual(errs, []);
  const applied = applyVariantOverrides(
    extracted.remainingLines,
    extracted.variants,
    extracted.variantNames,
    'lite',
    errs,
  );
  assert.deepEqual(errs, []);
  assert.equal(applied.some((l) => l.text.includes('hs_top')), false);
  assert.equal(applied[0].text, 'part housing material=abs_black:');
  const caseLine = applied.find((l) => l.text.includes('case_main'));
  assert.equal(caseLine?.text, 'place housing as case_main at=[0, 0, 0] material=titanium_satin');

  // End-to-end compileBarocad with part + place + suppress + override material= (#6383 exact syntax)
  const asmSrc = [
    'material alu_raw base="#cbd5e1" metalness=0.85 roughness=0.25',
    'material abs_black base="#18181b" metalness=0.05 roughness=0.55',
    'material titanium_satin base="#9ca3af" metalness=0.9 roughness=0.3',
    'param H = 24',
    'part housing material=alu_raw:',
    '  box body size=[40, 30, H]',
    'part heatsink material=alu_raw:',
    '  box fin size=[20, 20, 6] at=[0, 0, H/2 + 3]',
    'part badge material=alu_raw:',
    '  box plate size=[10, 4, 1] at=[0, 15, 0]',
    'place housing',
    'place heatsink',
    'place badge',
    'variant lite:',
    '  param H = 20',
    '  suppress heatsink, badge',
    '  override housing material=abs_black',
    'variant pro:',
    '  param H = 28',
    '  override housing material=titanium_satin',
  ].join('\n');

  const asmBase = compileBarocad(asmSrc);
  assert.equal(asmBase.ok, true, asmBase.ok ? '' : asmBase.errors.join('; '));
  if (asmBase.ok) {
    assert.equal(asmBase.evaluatedBodyCount, 3);
    assert.deepEqual(asmBase.variants, ['lite', 'pro']);
  }

  const asmLite = compileBarocad(asmSrc, undefined, { variant: 'lite' });
  assert.equal(asmLite.ok, true, asmLite.ok ? '' : asmLite.errors.join('; '));
  if (asmLite.ok) {
    assert.equal(asmLite.evaluatedBodyCount, 1);
    const ev = evaluateDoc(asmLite.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const h = ev.bodies[0];
      assert.ok(Math.abs(h.mesh.bounds.max[2] - h.mesh.bounds.min[2] - 20) < 1e-4);
      assert.equal(asmLite.render?.bodyAppearances?.[h.key]?.color, '#18181b');
    }
  }

  const asmPro = compileBarocad(asmSrc, undefined, { variant: 'pro' });
  assert.equal(asmPro.ok, true, asmPro.ok ? '' : asmPro.errors.join('; '));
  if (asmPro.ok) {
    assert.equal(asmPro.evaluatedBodyCount, 3);
    const ev = evaluateDoc(asmPro.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const h = ev.bodies.find((b) => asmPro.doc.bodies?.[b.key]?.name?.includes('housing'));
      assert.ok(h);
      assert.ok(Math.abs(h.mesh.bounds.max[2] - h.mesh.bounds.min[2] - 28) < 1e-4);
      assert.equal(asmPro.render?.bodyAppearances?.[h.key]?.color, '#9ca3af');
    }
  }

  // Mate referencing a suppressed part is rejected with a clear diagnostic
  const mateSuppressed = compileBarocad([
    'part housing:',
    '  box b size=[20, 20, 10]',
    'part heatsink:',
    '  box f size=[10, 10, 4] at=[0, 0, 7]',
    'place housing',
    'place heatsink',
    'mate m1 fastened housing heatsink',
    'variant lite:',
    '  suppress heatsink',
  ].join('\n'), undefined, { variant: 'lite' });
  assert.equal(mateSuppressed.ok, false);
  if (!mateSuppressed.ok) {
    assert.match(mateSuppressed.errors.join('\n'), /Mate references suppressed target "heatsink"/i);
  }

  // Unknown material in override reuses existing material validation
  const badMatOverride = compileBarocad([
    'part housing:',
    '  box b size=[20, 20, 10]',
    'place housing',
    'variant lite:',
    '  override housing material=unobtanium',
  ].join('\n'), undefined, { variant: 'lite' });
  assert.equal(badMatOverride.ok, false);
  if (!badMatOverride.ok) {
    assert.match(badMatOverride.errors.join('\n'), /Unknown material "unobtanium"/i);
  }

  // CE4b regression: suppressing a subassembly must not materialize its orphaned child part template at origin
  const subSuppressSrc = [
    'material alu base="#cbd5e1" metalness=0.85 roughness=0.25',
    'part leg material=alu:',
    '  box l size=[4, 4, 20]',
    'part top material=alu:',
    '  box t size=[40, 40, 4] at=[0, 0, 12]',
    'subassembly stand:',
    '  place leg as l1 at=[-10, -10, 0]',
    '  place leg as l2 at=[10, 10, 0]',
    'place top',
    'place stand as s1',
    'variant headless:',
    '  suppress stand',
  ].join('\n');
  const subBase = compileBarocad(subSuppressSrc);
  assert.equal(subBase.ok, true, subBase.ok ? '' : subBase.errors.join('; '));
  if (subBase.ok) assert.equal(subBase.evaluatedBodyCount, 3);
  const subHeadless = compileBarocad(subSuppressSrc, undefined, { variant: 'headless' });
  assert.equal(subHeadless.ok, true, subHeadless.ok ? '' : subHeadless.errors.join('; '));
  if (subHeadless.ok) {
    assert.equal(subHeadless.evaluatedBodyCount, 1);
    const names = Object.values(subHeadless.doc.bodies ?? {}).map((b) => b.name);
    assert.deepEqual(names, ['top_1.t']);
  }

  // CE4g regression: suppressing the sole alias of a part must not materialize its unplaced template at origin
  const soleAliasSrc = [
    'part housing:',
    '  box b size=[20, 20, 10]',
    'part heatsink:',
    '  box f size=[10, 10, 4] at=[0, 0, 7]',
    'place housing as h1',
    'place heatsink as hs_top',
    'variant lite:',
    '  suppress hs_top',
  ].join('\n');
  const soleBase = compileBarocad(soleAliasSrc);
  assert.equal(soleBase.ok, true, soleBase.ok ? '' : soleBase.errors.join('; '));
  if (soleBase.ok) assert.equal(soleBase.evaluatedBodyCount, 2);
  const soleLite = compileBarocad(soleAliasSrc, undefined, { variant: 'lite' });
  assert.equal(soleLite.ok, true, soleLite.ok ? '' : soleLite.errors.join('; '));
  if (soleLite.ok) {
    assert.equal(soleLite.evaluatedBodyCount, 1);
    const names = Object.values(soleLite.doc.bodies ?? {}).map((b) => b.name);
    assert.deepEqual(names, ['h1.b']);
  }

  // Guard: genuinely unplaced standalone part templates (zero refs BEFORE suppression) are preserved
  const standaloneKept = compileBarocad([
    'part standalone:',
    '  box s size=[6, 6, 6] at=[30, 0, 0]',
    'part temp:',
    '  box t size=[10, 10, 10]',
    'place temp as t1',
    'variant only_standalone:',
    '  suppress t1',
  ].join('\n'), undefined, { variant: 'only_standalone' });
  assert.equal(standaloneKept.ok, true, standaloneKept.ok ? '' : standaloneKept.errors.join('; '));
  if (standaloneKept.ok) {
    assert.equal(standaloneKept.evaluatedBodyCount, 1);
    const names = Object.values(standaloneKept.doc.bodies ?? {}).map((b) => b.name);
    assert.deepEqual(names, ['standalone.s']);
  }

  // CE2b regression: mate referencing alias of a suppressed template reports suppressed target diagnostic
  const mateAliasSuppressed = compileBarocad([
    'part housing:',
    '  box b size=[20, 20, 10]',
    'part heatsink:',
    '  box f size=[10, 10, 4] at=[0, 0, 7]',
    'place housing as h1',
    'place heatsink as hs1',
    'mate m1 fastened h1 hs1',
    'variant lite:',
    '  suppress heatsink',
  ].join('\n'), undefined, { variant: 'lite' });
  assert.equal(mateAliasSuppressed.ok, false);
  if (!mateAliasSuppressed.ok) {
    assert.match(mateAliasSuppressed.errors.join('\n'), /Mate references suppressed target "heatsink"/i);
  }
});

test('decompileStudioDocToBarocad round-trips top-level datum planes/axes and part BOM meta (#6372)', () => {
  const src = [
    'datum mid_y plane=xz y=0',
    'datum mid_x plane=yz x=15.5',
    'datum hole_ax axis=z at=[10, -5, 0]',
    'part housing process="CNC 5축 가공" finish_spec="경질 아노다이징 Type III" tol="ISO 2768-m (±0.1)":',
    '  box h size=[40,30,12] anchor=base',
    'place housing as h1',
  ].join('\n');
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('\n'));
  if (!res.ok) return;

  const decInMem = decompileStudioDocToBarocad(res.doc);
  assert.match(decInMem, /^datum mid_y plane=xz y=0$/m);
  assert.match(decInMem, /^datum mid_x plane=yz x=15\.5$/m);
  assert.match(decInMem, /^datum hole_ax axis=z at=\[10, -5, 0\]$/m);
  assert.match(decInMem, /process="CNC 5축 가공"/);
  assert.match(decInMem, /finish_spec="경질 아노다이징 Type III"/);
  assert.match(decInMem, /tol="ISO 2768-m \(±0\.1\)"/);
  // Must not leak top-level datum declarations inside part bodies
  assert.equal(/^ {2}datum /m.test(decInMem), false);

  const serialized = JSON.parse(JSON.stringify(res.doc)) as typeof res.doc;
  const dec = decompileStudioDocToBarocad(serialized);
  assert.match(dec, /^datum mid_y plane=xz y=0$/m);
  assert.match(dec, /^datum mid_x plane=yz x=15\.5$/m);
  assert.match(dec, /^datum hole_ax axis=z at=\[10, -5, 0\]$/m);

  const res2 = compileBarocad(decInMem);
  assert.equal(res2.ok, true, res2.ok ? '' : res2.errors.join('\n'));
  if (!res2.ok) return;
  assert.deepEqual(res2.datums?.mid_y?.plane, 'xz');
  assert.equal(res2.datums?.mid_y?.kind === 'plane' ? res2.datums.mid_y.offset : NaN, 0);
  assert.equal(res2.datums?.mid_x?.kind === 'plane' ? res2.datums.mid_x.offset : NaN, 15.5);
  assert.deepEqual(res2.datums?.hole_ax?.kind === 'axis' ? res2.datums.hole_ax.at : null, [10, -5, 0]);

  // Adversarial: malformed JSON & prototype-key/non-finite entries are ignored safely
  const poison = JSON.parse(JSON.stringify(res.doc)) as typeof res.doc;
  if (poison.render?.materials) {
    poison.render.materials['barocad:datums'] = JSON.stringify([
      { kind: 'plane', name: '__proto__', plane: 'xy', offset: 0 },
      { kind: 'axis', name: 'bad_ax', axis: 'z', at: [1, 'NaN', 0] },
      { kind: 'plane', name: 'valid_p', plane: 'xy', offset: 4 },
    ]);
  }
  const decPoison = decompileStudioDocToBarocad(poison);
  assert.equal(decPoison.includes('__proto__'), false);
  assert.equal(decPoison.includes('bad_ax'), false);
  assert.match(decPoison, /^datum valid_p plane=xy z=4$/m);
});

test('#6460 decompile normalizes variant suppress/override targets so active-variant RT recompiles to the same geometry', () => {
  const src = [
    'param body_h = 28 [16..48]',
    'material al preset=aluminum_champagne finish=brushed_metal finish_axis=x',
    'material blk preset=aluminum_anodized_black finish=bead_blasted',
    'part base material=al:',
    '  box b size=[90,60,body_h] at=[0,0,body_h/2]',
    'part cap material=al:',
    '  box c size=[78,48,10] at=[0,0,5]',
    'part badge material=blk:',
    '  box bg size=[28,8,2] at=[0,0,1]',
    'place base as b1',
    'place cap as c1 on b1.top',
    'place badge as bg1 on c1.top at=[20,10,0]',
    'variant tall_dark:',
    '  param body_h = 40',
    '  suppress badge',
    '  override c1 material=blk',
  ].join('\n');
  const vol = (r: Extract<ReturnType<typeof compileBarocad>, { ok: true }>) =>
    r.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  for (const variant of [undefined, 'tall_dark'] as const) {
    const res = compileBarocad(src, 'issue-6460', { strictChecks: false, variant });
    assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
    if (!res.ok) continue;
    const dec = decompileStudioDocToBarocad(JSON.parse(JSON.stringify(res.doc)) as typeof res.doc);
    assert.match(dec, /^variant tall_dark:$/m, dec);
    assert.match(dec, /^ {2}param body_h = 40$/m, dec);
    assert.match(dec, /^ {2}# suppress badge \(already applied or renamed by decompile\)$/m, dec);
    assert.match(dec, /^ {2}# override c1 material=blk /m, dec);
    for (const v2 of [undefined, 'tall_dark'] as const) {
      const rt = compileBarocad(dec, 'issue-6460-rt', { strictChecks: false, variant: v2 });
      assert.equal(rt.ok, true, `variant=${variant} rt=${v2}: ${rt.ok ? '' : rt.errors.join('; ')}`);
      if (rt.ok) {
        // The decompiled text is the baked configuration: geometry must match whichever variant compiled it.
        assert.equal(rt.evalResult.bodies.length, res.evalResult.bodies.length);
        assert.ok(Math.abs(vol(rt) - vol(res)) <= 1e-6 * vol(res), `variant=${variant} rt=${v2}: ${vol(rt)} vs ${vol(res)}`);
      }
    }
  }

  // Targets that survive decompile under the same name stay live; only missing ones are commented.
  const keepRes = compileBarocad([
    'box f1 size=[10, 10, 4] anchor=base at=[-40, -25, 0]',
    'box f2 size=[10, 10, 4] anchor=base at=[40, 25, 0]',
    'variant lite:',
    '  suppress f2',
  ].join('\n'), 'issue-6460-keep');
  assert.equal(keepRes.ok, true, keepRes.ok ? '' : keepRes.errors.join('; '));
  if (keepRes.ok) {
    const keepDec = decompileStudioDocToBarocad(keepRes.doc);
    assert.match(keepDec, /^extrude f2 /m, keepDec);
    assert.match(keepDec, /^ {2}suppress f2$/m, keepDec);
    const lite = compileBarocad(keepDec, 'issue-6460-keep-rt', { variant: 'lite' });
    assert.equal(lite.ok, true, lite.ok ? '' : lite.errors.join('; '));
    if (lite.ok) assert.equal(lite.evalResult.bodies.length, 1);
  }
  // Partial multi-target suppress keeps the live target and comments only the missing one.
  assert.deepEqual(
    finalizeDecompiledVariants(['variant v:', '  suppress f2, ghost', 'material m1 base="#fff"', 'extrude f2 from sk depth=4']),
    ['variant v:', '  suppress f2\n  # suppress ghost (already applied or renamed by decompile)', 'material m1 base="#fff"', 'extrude f2 from sk depth=4'],
  );

  // Adversarial: targets colliding with decompiled sketch / param ids must not stay live, and a material
  // override must never be re-bound by coincidental `mat_N` name equality (decompile renumbers materials).
  const collisions: readonly { label: string; src: string; variant: string }[] = [
    {
      label: 'sketch-id collision',
      src: ['part sk_1:', '  box q size=[10,10,10]', 'part other:', '  box o size=[5,5,5]', 'place sk_1 as p1', 'place other as p2 at=[30,0,0]', 'variant lite:', '  suppress sk_1'].join('\n'),
      variant: 'lite',
    },
    {
      label: 'param-name collision',
      src: ['param p1 = 10', 'part p1:', '  box q size=[p1,10,10]', 'part other:', '  box o size=[5,5,5]', 'place p1 as inst', 'place other as p2 at=[30,0,0]', 'variant lite:', '  suppress p1'].join('\n'),
      variant: 'lite',
    },
    {
      label: 'material-name swap',
      src: ['material mat_2 preset=aluminum_anodized_black', 'material mat_1 preset=aluminum_champagne', 'box a size=[10,10,10] material=mat_2', 'box c size=[10,10,10] at=[60,0,0] material=mat_1', 'variant dark:', '  override c material=mat_2'].join('\n'),
      variant: 'dark',
    },
  ];
  for (const c of collisions) {
    for (const compiledWith of [undefined, c.variant]) {
      const res = compileBarocad(c.src, 'issue-6460-collide', { strictChecks: false, variant: compiledWith });
      assert.equal(res.ok, true, `${c.label}: ${res.ok ? '' : res.errors.join('; ')}`);
      if (!res.ok) continue;
      const dec = decompileStudioDocToBarocad(res.doc);
      assert.doesNotMatch(dec, /^ {2}(suppress|override) /m, `${c.label}: stale directive left live\n${dec}`);
      const rt = compileBarocad(dec, 'issue-6460-collide-rt', { strictChecks: false, variant: c.variant });
      assert.equal(rt.ok, true, `${c.label} (compiled with ${compiledWith}): ${rt.ok ? '' : rt.errors.join('; ')}`);
      if (rt.ok) {
        const appearances = (r: typeof rt) => Object.values(r.doc.render?.appearances ?? {}).map((a) => a?.color).sort().join(',');
        assert.equal(appearances(rt), appearances(res), `${c.label}: RT changed body appearances`);
      }
    }
  }
});

test('#6443 decompileStudioDocToBarocad re-emits top-level variant blocks and recompiles with options.variant', () => {
  const src = [
    'param h = 10',
    'variant tall:',
    '  param h = 25',
    'part col:',
    '  sketch sk on xy:',
    '    rect cx=0 cy=0 w=20 h=20',
    '  extrude col_body from sk h=h',
    'place col as col1 at=[0, 0, 0]',
    'check grounded == true',
    'check floating_parts == 0',
  ].join('\n');
  const res = compileBarocad(src, 'issue-6443', { variant: 'tall' });
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('\n'));
  if (!res.ok) return;

  const serialized = JSON.parse(JSON.stringify(res.doc)) as typeof res.doc;
  const dec = decompileStudioDocToBarocad(serialized);
  assert.match(dec, /^variant tall:$/m, dec);
  assert.match(dec, /^ {2}param h = 25$/m, dec);

  const recompiled = compileBarocad(dec, 'issue-6443-rt', { variant: 'tall' });
  assert.equal(recompiled.ok, true, recompiled.ok ? '' : recompiled.errors.join('\n'));
  if (recompiled.ok) {
    assert.deepEqual(recompiled.variants, ['tall']);
  }

  // Adversarial: comma-separated suppress must not duplicate lines, and forbidden names must be dropped.
  const multiSupSrc = [
    'param h = 10',
    'variant lite:',
    '  suppress rib1, rib2',
    'box base size=[20, 20, 10] anchor=base',
    'box rib1 size=[4, 4, 4] anchor=base at=[20, 0, 0]',
    'box rib2 size=[4, 4, 4] anchor=base at=[-20, 0, 0]',
  ].join('\n');
  const multiRes = compileBarocad(multiSupSrc, 'issue-6443-sup');
  assert.equal(multiRes.ok, true, multiRes.ok ? '' : multiRes.errors.join('\n'));
  if (multiRes.ok) {
    const multiDec = decompileStudioDocToBarocad(JSON.parse(JSON.stringify(multiRes.doc)) as typeof multiRes.doc);
    assert.equal(multiDec.match(/suppress rib1, rib2/g)?.length, 1, multiDec);
  }
  const poison = JSON.parse(JSON.stringify(res.doc)) as typeof res.doc;
  if (poison.render?.materials) {
    poison.render.materials['barocad:variants'] = JSON.stringify([
      { name: '__proto__', lines: ['param x = 1'] },
      { name: 'constructor', lines: ['param y = 2'] },
      { name: 'ok_var', lines: ['param z = 3', 'param bad = 1\nbox hack w=1'] },
    ]);
  }
  const decPoison = decompileStudioDocToBarocad(poison);
  assert.equal(decPoison.includes('__proto__'), false);
  assert.equal(decPoison.includes('constructor'), false);
  assert.equal(decPoison.includes('box hack'), false);
  assert.match(decPoison, /^variant ok_var:$/m);
});

test('place multi-constraint supports on+align, on+coaxial+align, tangent, and conflict diagnostics (#6382)', () => {
  const boundsOfName = (res: Extract<ReturnType<typeof compileBarocad>, { ok: true }>, name: string) => {
    const ev = evaluateDoc(res.doc, 1);
    assert.equal(ev.ok, true);
    if (!ev.ok) throw new Error('evaluateDoc failed');
    const body = ev.bodies.find((b) => res.doc.bodies?.[b.key]?.name === name);
    assert.ok(body, `expected body "${name}"`);
    return body.mesh.bounds;
  };

  // 1. on + align with align_offset= (and offset= alias)
  const onAlignRes = compileBarocad([
    'part base:',
    '  box b size=[40, 30, 10]',
    'part brk:',
    '  box k size=[10, 8, 6]',
    'place base as base',
    'place brk as b1 on base.top flush=true align=base.left align_offset=-2',
    'place brk as b2 on base.top flush=true align=base.front offset=1.5',
  ].join('\n'));
  assert.equal(onAlignRes.ok, true, onAlignRes.ok ? '' : onAlignRes.errors.join('\n'));
  if (onAlignRes.ok) {
    const baseBox = boundsOfName(onAlignRes, 'base.b');
    const b1Box = boundsOfName(onAlignRes, 'b1.k');
    const b2Box = boundsOfName(onAlignRes, 'b2.k');
    assert.ok(Math.abs(b1Box.min[2] - baseBox.max[2]) < 1e-4, `b1 z flush: ${b1Box.min[2]} vs ${baseBox.max[2]}`);
    assert.ok(Math.abs(b1Box.max[1] - (baseBox.max[1] - 2)) < 1e-4, `b1 left align offset: ${b1Box.max[1]} vs ${baseBox.max[1] - 2}`);
    assert.ok(Math.abs(b2Box.min[2] - baseBox.max[2]) < 1e-4, `b2 z flush: ${b2Box.min[2]} vs ${baseBox.max[2]}`);
    assert.ok(Math.abs(b2Box.max[0] - (baseBox.max[0] + 1.5)) < 1e-4, `b2 front offset: ${b2Box.max[0]} vs ${baseBox.max[0] + 1.5}`);
  }

  // 2. on + coaxial + align when consistent (0 residual on shared Y axis)
  // base: 40x30x10 (Y in [-15, 15], hole at [6, 5, 0]). pin: r=3 (Y span [-3, 3]).
  // align=base.left offset=-7 places pin.max[1] at 15 - 7 = 8, so pin center Y = 5 -> matches hole Y=5!
  const onCoaxAlignOk = compileBarocad([
    'part base:',
    '  box b size=[40, 30, 10]',
    '  hole b d=8 at=[6, 5, 0] through=true',
    'part pin:',
    '  cylinder c r=3 h=12',
    'place base as base',
    'place pin as p1 on base.top flush=true coaxial=base.bore align=base.left align_offset=-7',
  ].join('\n'));
  assert.equal(onCoaxAlignOk.ok, true, onCoaxAlignOk.ok ? '' : onCoaxAlignOk.errors.join('\n'));
  if (onCoaxAlignOk.ok) {
    const baseBox = boundsOfName(onCoaxAlignOk, 'base.b');
    const p1Box = boundsOfName(onCoaxAlignOk, 'p1.c');
    const p1Cx = 0.5 * (p1Box.min[0] + p1Box.max[0]);
    const p1Cy = 0.5 * (p1Box.min[1] + p1Box.max[1]);
    assert.ok(Math.abs(p1Box.min[2] - baseBox.max[2]) < 1e-4);
    assert.ok(Math.abs(p1Cx - 6) < 1e-3, `p1 cx=${p1Cx}`);
    assert.ok(Math.abs(p1Cy - 5) < 1e-3, `p1 cy=${p1Cy}`);
  }

  // 3. tangent=<target>.outer (coincident defaults to +X, offset vector preserves direction) and planar face tangent
  const tangentRes = compileBarocad([
    'part cam:',
    '  cylinder c r=15 h=8',
    'part roller:',
    '  cylinder r r=5 h=8',
    'place cam as cam',
    'place roller as r_px tangent=cam.outer',
    'place roller as r_py at=[0, 10, 0] tangent=cam.outer',
    'place roller as r_top on cam.top flush=true tangent=cam.outer at=[10, 0, 0]',
    'place roller as r_face tangent=cam.left',
  ].join('\n'));
  assert.equal(tangentRes.ok, true, tangentRes.ok ? '' : tangentRes.errors.join('\n'));
  if (tangentRes.ok) {
    const camBox = boundsOfName(tangentRes, 'cam.c');
    const rPx = boundsOfName(tangentRes, 'r_px.r');
    const rPy = boundsOfName(tangentRes, 'r_py.r');
    const rTop = boundsOfName(tangentRes, 'r_top.r');
    const rFace = boundsOfName(tangentRes, 'r_face.r');
    assert.ok(Math.abs(0.5 * (rPx.min[0] + rPx.max[0]) - 20) < 1e-3);
    assert.ok(Math.abs(0.5 * (rPx.min[1] + rPx.max[1])) < 1e-3);
    assert.ok(Math.abs(0.5 * (rPy.min[1] + rPy.max[1]) - 20) < 1e-3);
    assert.ok(Math.abs(rTop.min[2] - camBox.max[2]) < 1e-4);
    assert.ok(Math.abs(0.5 * (rTop.min[0] + rTop.max[0]) - 20) < 1e-3);
    assert.ok(Math.abs(rFace.min[1] - camBox.max[1]) < 1e-4);
  }

  // 4. Over-constrained conflicts report both constraint names and exact residual in mm
  const conflictOnAlign = compileBarocad([
    'part base:',
    '  box b size=[40, 30, 10]',
    'part brk:',
    '  box k size=[10, 8, 6]',
    'place base as base',
    'place brk as b1 on base.top flush=true align=base.top',
  ].join('\n'));
  assert.equal(conflictOnAlign.ok, false);
  if (!conflictOnAlign.ok) {
    const msg = conflictOnAlign.errors.join('\n');
    assert.match(msg, /on base\.top/);
    assert.match(msg, /align=base\.top/);
    assert.match(msg, /residual=6\.0000 mm/);
  }

  const conflictCoaxAlign = compileBarocad([
    'part base:',
    '  box b size=[40, 30, 10]',
    '  hole b d=8 at=[6, 5, 0] through=true',
    'part pin:',
    '  cylinder c r=3 h=12',
    'place base as base',
    'place pin as p1 on base.top flush=true coaxial=base.bore align=base.left',
  ].join('\n'));
  assert.equal(conflictCoaxAlign.ok, false);
  if (!conflictCoaxAlign.ok) {
    const msg = conflictCoaxAlign.errors.join('\n');
    assert.match(msg, /coaxial=base\.bore/);
    assert.match(msg, /align=base\.left/);
    assert.match(msg, /residual=7\.0000 mm/);
  }

  // 5. Validation errors: unknown target, invalid face, non-finite offset, orphan align_offset
  const badCases: { src: string; expectRe: RegExp }[] = [
    {
      src: 'part p:\n  box b size=[10,10,10]\nplace p align=missing.left',
      expectRe: /target part\/instance "missing" has not been placed yet/,
    },
    {
      src: 'part p:\n  box b size=[10,10,10]\nplace p as p1\nplace p align=p1.outer',
      expectRe: /Invalid place align face "outer"/,
    },
    {
      src: 'part p:\n  box b size=[10,10,10]\nplace p as p1\nplace p tangent=p1.diagonal',
      expectRe: /Invalid place tangent face "diagonal"/,
    },
    {
      src: 'part p:\n  box b size=[10,10,10]\nplace p as p1\nplace p align=p1.left align_offset=1/0',
      expectRe: /Division by zero|finite number/,
    },
    {
      src: 'part p:\n  box b size=[10,10,10]\nplace p as p1\nplace p align_offset=2',
      expectRe: /requires align=/,
    },
  ];
  for (const tc of badCases) {
    const res = compileBarocad(tc.src);
    assert.equal(res.ok, false, `expected failure for: ${tc.src}`);
    if (!res.ok) {
      assert.match(res.errors.join('\n'), tc.expectRe);
    }
  }
});

test('#6677 #6680 #6683: multi-body cutaway Stage 3 fixed-point, host-cut decal preservation, and explode+flex_pipe lossless RT', () => {
  // #6677: 2-body plane cutaway, 3-body quadrant cutaway, and live-body identity clones pass Stage 1-3 RT
  for (const [src, expectBodies, requireExactText] of [
    [['box a size=[40, 20, 10] at=[0, 0, 5]', 'box b size=[40, 20, 10] at=[0, 0, 20]', 'cutaway plane=x offset=0 keep=positive'].join('\n'), 2, true],
    [['box a size=[40, 20, 10] at=[0, 0, 5]', 'box b size=[40, 20, 10] at=[0, 0, 20]', 'box c size=[40, 20, 10] at=[0, 0, 35]', 'cutaway quadrant=[+x, +y] offset=[0, 0]'].join('\n'), 3, true],
    [['box cutter size=[10, 10, 10] at=[0, 0, 5]', 'clone c1 from cutter at=[0, 0, 0]', 'box a size=[40, 20, 10] at=[0, 0, 5]', 'subtract a cutter as a_cut'].join('\n'), 2, true],
    [['box cutter size=[10, 10, 10] at=[0, 0, 5]', 'clone c1 from cutter at=[0, 0, 0]', 'clone c2 from c1 at=[0, 0, 0]', 'clone c3 from c2 at=[30, 0, 0]', 'box a size=[40, 20, 10] at=[0, 0, 5]', 'subtract a c1 as a_cut', 'box b size=[40, 20, 10] at=[0, 0, 20]', 'subtract b c2 as b_cut'].join('\n'), 4, false],
  ] as const) {
    const fp = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true, requireExactTextFixedPoint: requireExactText });
    assert.equal(fp.ok, true, fp.errors.join('; '));
    assert.equal(fp.bodyCount, expectBodies);
    assert.equal(fp.astLineCountDiff, 0);
    assert.ok(fp.volRelErr <= 1e-6 && fp.fixedPointVolRelErr <= 1e-6 && fp.maxAabbDiffMm <= 1e-6);
    if (requireExactText) assert.equal(fp.exactTextFixedPoint, true);
  }

  // #6680: cutaway slicing decal host clears host-relative decal metadata so un-cut decal stays at exact world coords
  const decalCutSrc = [
    'box b1 size=[160, 100, 22] anchor=base',
    'engrave b1 face=top text="BARO" at=[-28, 30] size=10 depth=0.3 mode=decal color="#ffffff"',
    'cutaway plane=x offset=36 keep=negative',
  ].join('\n');
  const fpDecal = verifyBarocadRoundTripFixedPoint(decalCutSrc, { strictBrep: true, maxVolumeRelErr: 1e-4, maxAabbDiffMm: 1e-3 });
  assert.equal(fpDecal.ok, true, fpDecal.errors.join('; '));
  assert.ok(fpDecal.maxAabbDiffMm <= 1e-3, `maxAabbDiffMm=${fpDecal.maxAabbDiffMm}`);

  // #6683: explode + flex_pipe re-registers compiled flex_pipes on post-explode StudioDoc for lossless RT
  const flexExplodeSrc = [
    'box b1 size=[40, 40, 10] anchor=base',
    'flex_pipe hose from=[-28, -16, 28] to=[34, -16, 36] r=3 wall=0.8 dir_from=[1, 0, 0] dir_to=[1, 0, 0] sag=4',
    'explode grid=true gap=18 z_ground=true',
  ].join('\n');
  const fpFlex = verifyBarocadRoundTripFixedPoint(flexExplodeSrc, { strictBrep: true, maxVolumeRelErr: 1e-5, maxAabbDiffMm: 1e-3 });
  assert.equal(fpFlex.ok, true, fpFlex.errors.join('; '));
  assert.match(fpFlex.decompiled1, /\bflex_pipe\s+hose\b/);
  assert.ok(fpFlex.maxAabbDiffMm <= 1e-3, `maxAabbDiffMm=${fpFlex.maxAabbDiffMm}`);
});

test('#6717: explode radial=true and axis= resolve unique part-scoped internal body IDs and refuse ambiguous targets', () => {
  // 1. Exact #6717 repro: unplaced part internal body `yaw_post` as radial explode anchor
  const radialSrc = [
    'part gimbal:',
    '  cylinder yaw_post r=8 h=28 axis=z anchor=base at=[0, 0, 0]',
    '  box arm size=[40, 10, 10] anchor=base at=[30, 0, 0]',
    'explode radial=true factor=1.6 from=yaw_post z_ground=true',
  ].join('\n');
  const rRadial = compileBarocad(radialSrc);
  assert.equal(rRadial.ok, true, rRadial.ok ? '' : rRadial.errors.join('; '));
  if (rRadial.ok) {
    assert.equal(rRadial.evaluatedBodyCount, 2);
    const armBody = rRadial.evalResult.bodies.find((b) => rRadial.doc.bodies?.[b.key]?.name === 'gimbal.arm');
    const postBody = rRadial.evalResult.bodies.find((b) => rRadial.doc.bodies?.[b.key]?.name === 'gimbal.yaw_post');
    assert.ok(armBody && postBody);
    const aabbOf = (pos: ArrayLike<number>) => {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity;
      for (let i = 0; i < pos.length; i += 3) {
        if (pos[i] < minX) minX = pos[i];
        if (pos[i] > maxX) maxX = pos[i];
        if (pos[i + 2] < minZ) minZ = pos[i + 2];
      }
      return { cx: 0.5 * (minX + maxX), minZ };
    };
    const postBox = aabbOf(postBody.mesh.positions);
    const armBox = aabbOf(armBody.mesh.positions);
    // Anchor yaw_post stays at cx=0; arm (cx=30) shifts radially by (30 - 0) * (1.6 - 1) = +18 -> cx=48, and z_ground lifts minZ to 0
    assert.ok(Math.abs(postBox.cx) <= 1e-3, `expected yaw_post anchored at cx=0, got ${postBox.cx}`);
    assert.ok(Math.abs(armBox.cx - 48) <= 1e-2, `expected arm shifted to cx=48, got ${armBox.cx}`);
    assert.ok(Math.min(postBox.minZ, armBox.minZ) >= -1e-4, `expected z_ground >= 0`);
  }
  const fpRadial = verifyBarocadRoundTripFixedPoint(radialSrc, { strictBrep: true });
  assert.equal(fpRadial.ok, true, fpRadial.errors.join('; '));
  assert.ok(fpRadial.maxAabbDiffMm <= 1e-3);

  // 2. Placed single-instance part internal body with axis=x explode
  const placedAxisSrc = [
    'part gimbal:',
    '  cylinder yaw_post r=8 h=28 axis=z anchor=base at=[0, 0, 0]',
    '  box arm size=[40, 10, 10] anchor=base at=[30, 0, 0]',
    'place gimbal as g1 at=[10, 0, 0]',
    'explode axis=x factor=2.0 from=yaw_post',
  ].join('\n');
  const rAxis = compileBarocad(placedAxisSrc);
  assert.equal(rAxis.ok, true, rAxis.ok ? '' : rAxis.errors.join('; '));
  const fpAxis = verifyBarocadRoundTripFixedPoint(placedAxisSrc, { strictBrep: true });
  assert.equal(fpAxis.ok, true, fpAxis.errors.join('; '));

  // 3. Ambiguous unqualified internal body across two parts must refuse with candidates
  const ambigSrc = [
    'part p1:',
    '  box post size=[10, 10, 10] anchor=base at=[0, 0, 0]',
    'part p2:',
    '  box post size=[10, 10, 10] anchor=base at=[40, 0, 0]',
    'explode radial=true factor=1.5 from=post',
  ].join('\n');
  const rAmbig = compileBarocad(ambigSrc);
  assert.equal(rAmbig.ok, false, 'ambiguous explode from=post must fail');
  if (!rAmbig.ok) {
    assert.match(rAmbig.errors.join('\n'), /ambiguous.*p1\.post.*p2\.post/i);
  }

  // 4. Qualifying ambiguous target (`from=p1.post`) succeeds
  const qualSrc = ambigSrc.replace('from=post', 'from=p1.post');
  const rQual = compileBarocad(qualSrc);
  assert.equal(rQual.ok, true, rQual.ok ? '' : rQual.errors.join('; '));
});

test('#6714: variant suppress and override material= resolve part-scoped internal bodies (unqualified, qualified, and instance-cloned)', () => {
  // 1. Exact #6714 repro: unplaced part with internal bodies `body` and `fin`
  const baseSrc = [
    'material m_al preset=aluminum_champagne',
    'material m_carb preset=carbon_twill_gloss',
    'part housing material=m_al:',
    '  box body size=[50, 40, 20] anchor=base at=[0, 0, 0]',
    '  box fin size=[6, 30, 10] anchor=base at=[0, 0, 20]',
    '  fillet fin r=1',
    'variant stealth:',
    '  suppress fin',
    '  override body material=m_carb',
  ].join('\n');
  const rDefault = compileBarocad(baseSrc, 'vp');
  assert.equal(rDefault.ok, true, rDefault.ok ? '' : rDefault.errors.join('; '));
  if (rDefault.ok) assert.equal(rDefault.evaluatedBodyCount, 2);

  const rStealth = compileBarocad(baseSrc, 'vp', { variant: 'stealth' });
  assert.equal(rStealth.ok, true, rStealth.ok ? '' : rStealth.errors.join('; '));
  if (rStealth.ok) {
    assert.equal(rStealth.evaluatedBodyCount, 1);
    const names = Object.values(rStealth.doc.bodies ?? {}).map((b) => b.name);
    assert.deepEqual(names, ['housing.body']);
    const bodyKey = Object.keys(rStealth.doc.bodies ?? {})[0];
    assert.equal(rStealth.doc.render?.appearances?.[bodyKey]?.finish?.kind, 'carbon_weave');
    // Decompile RT preserves baked variant state cleanly
    const dec = decompileStudioDocToBarocad(rStealth.doc);
    const rt = compileBarocad(dec, 'vp-rt', { variant: 'stealth' });
    assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
    if (rt.ok) assert.equal(rt.evaluatedBodyCount, 1);
  }

  // 2. Multi-instance placement: qualified `h1.fin` / `h1.body` clones part template so `h2` is untouched
  const multiInstSrc = [
    'material m_al preset=aluminum_champagne',
    'material m_carb preset=carbon_twill_gloss',
    'part housing material=m_al:',
    '  box body size=[30, 20, 10] anchor=base',
    '  box fin size=[4, 14, 6] anchor=base at=[0, 0, 10]',
    'place housing as h1 at=[0, 0, 0]',
    'place housing as h2 at=[50, 0, 0]',
    'variant h1_only:',
    '  suppress h1.fin',
    '  override h1.body material=m_carb',
  ].join('\n');
  const rH1 = compileBarocad(multiInstSrc, 'vp', { variant: 'h1_only' });
  assert.equal(rH1.ok, true, rH1.ok ? '' : rH1.errors.join('; '));
  if (rH1.ok) {
    assert.equal(rH1.evaluatedBodyCount, 3);
    const names = Object.values(rH1.doc.bodies ?? {}).map((b) => b.name).sort();
    assert.deepEqual(names, ['h1.body', 'h2.body', 'h2.fin']);
    const h1Key = Object.entries(rH1.doc.bodies ?? {}).find(([, m]) => m.name === 'h1.body')?.[0];
    const h2Key = Object.entries(rH1.doc.bodies ?? {}).find(([, m]) => m.name === 'h2.body')?.[0];
    assert.ok(h1Key && h2Key);
    assert.equal(rH1.doc.render?.appearances?.[h1Key]?.finish?.kind, 'carbon_weave');
    assert.notEqual(rH1.doc.render?.appearances?.[h2Key]?.finish?.kind, 'carbon_weave');
  }

  // 3. Ambiguous unqualified internal body across two parts refuses with qualified candidates; qualified succeeds
  const ambigSrc = [
    'material m_carb preset=carbon_twill_gloss',
    'part p1:',
    '  box deck_plate size=[20, 20, 4] anchor=base at=[0, 0, 0]',
    'part p2:',
    '  box deck_plate size=[20, 20, 4] anchor=base at=[40, 0, 0]',
    'variant lw:',
    '  override deck_plate material=m_carb',
  ].join('\n');
  const rAmbig = compileBarocad(ambigSrc, 'vp', { variant: 'lw' });
  assert.equal(rAmbig.ok, false);
  if (!rAmbig.ok) {
    assert.match(rAmbig.errors.join('\n'), /ambiguous.*p1\.deck_plate.*p2\.deck_plate/i);
  }
  const rQual = compileBarocad(ambigSrc.replace('override deck_plate', 'override p1.deck_plate'), 'vp', { variant: 'lw' });
  assert.equal(rQual.ok, true, rQual.ok ? '' : rQual.errors.join('; '));

  // 4. Refusal: cannot override material on suppressed part-internal body, and mate referencing suppressed body fails
  const conflictRes = compileBarocad([
    'material m_carb preset=carbon_twill_gloss',
    'part housing:',
    '  box body size=[30, 20, 10] anchor=base',
    '  box fin size=[4, 14, 6] anchor=base at=[0, 0, 10]',
    'variant bad:',
    '  suppress fin',
    '  override fin material=m_carb',
  ].join('\n'), 'vp', { variant: 'bad' });
  assert.equal(conflictRes.ok, false);
  if (!conflictRes.ok) {
    assert.match(conflictRes.errors.join('\n'), /cannot override material on suppressed target "fin"/i);
  }
});

test('#6671 #6669: cutaway culling a clone, its seed, or a mirror keep=true branch keeps doc.bodies/evalResult parity and Stage 3 exact fixed point', () => {
  const cases: readonly { readonly name: string; readonly src: string; readonly expectBodies: number; readonly expectVol: number }[] = [
    {
      name: '#6671 cutaway culls clone while seed survives',
      src: [
        'box base size=[100, 100, 10] at=[0, 0, 0]',
        'cylinder st_1 r=4 h=10 at=[-20, -20, 10]',
        'clone st_2 from st_1 at=[0, 40, 0]',
        'cutaway plane=y offset=0 keep=negative',
      ].join('\n'),
      expectBodies: 2,
      expectVol: 100 * 50 * 10 + Math.PI * 16 * 10,
    },
    {
      name: '#6669 cutaway culls seed while clone survives',
      src: [
        'box chassis size=[100, 80, 10] at=[0, 0, 5]',
        'box fin0 size=[10, 6, 15] at=[-40, -25, 17.5]',
        'clone fin1 from fin0 at=[0, 25, 17.5]',
        'cutaway plane=y offset=0 keep=positive',
      ].join('\n'),
      expectBodies: 2,
      expectVol: 100 * 40 * 10 + 10 * 3 * 15,
    },
    {
      name: '#6669 extended: seed + clone2 survive while clone1 is culled',
      src: [
        'box s1 size=[10, 10, 10] at=[30, 0, 5]',
        'clone s1_c from s1 at=[-60, 0, 0]',
        'clone s1_k from s1 at=[30, 0, 0]',
        'cutaway plane=x offset=0 keep=positive',
      ].join('\n'),
      expectBodies: 2,
      expectVol: 2 * 1000,
    },
    {
      name: 'cutaway culls filleted clone while seed survives',
      src: [
        'box base size=[100, 100, 10] at=[0, 0, 0]',
        'box p1 size=[16, 16, 16] at=[-20, -20, 13]',
        'clone p2 from p1 at=[0, 40, 0]',
        'fillet p2 r=2',
        'cutaway plane=y offset=0 keep=negative',
      ].join('\n'),
      expectBodies: 2,
      expectVol: 100 * 50 * 10 + 16 * 16 * 16,
    },
    {
      name: 'cutaway culls seed and clone1 while clone2 survives',
      src: [
        'box s1 size=[10, 10, 10] at=[-30, 0, 5]',
        'clone s2 from s1 at=[0, 20, 0]',
        'clone s3 from s1 at=[60, 0, 0]',
        'cutaway plane=x offset=0 keep=positive',
      ].join('\n'),
      expectBodies: 1,
      expectVol: 1000,
    },
    {
      name: 'mirror keep=true + cutaway culls mirrored copy',
      src: [
        'box base size=[120, 40, 10] at=[0, 0, 0]',
        'box b_l size=[20, 20, 20] at=[-40, 0, 15]',
        'mirror b_r from b_l across yz keep=true',
        'cutaway plane=x offset=0 keep=negative',
      ].join('\n'),
      expectBodies: 2,
      expectVol: 60 * 40 * 10 + 8000,
    },
    {
      name: 'mirror keep=true + cutaway culls original while mirrored copy survives',
      src: [
        'box base size=[120, 40, 10] at=[0, 0, 0]',
        'box b_l size=[20, 20, 20] at=[-40, 0, 15]',
        'mirror b_r from b_l across yz keep=true',
        'cutaway plane=x offset=0 keep=positive',
      ].join('\n'),
      expectBodies: 2,
      expectVol: 60 * 40 * 10 + 8000,
    },
  ];

  for (const tc of cases) {
    const c1 = compileBarocad(tc.src);
    assert.equal(c1.ok, true, `${tc.name}: compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.warnings.length, 0, `${tc.name}: unexpected warnings: ${c1.warnings.join('; ')}`);
    assert.equal(c1.kernelErrors.length, 0, `${tc.name}: unexpected kernelErrors: ${c1.kernelErrors.join('; ')}`);
    assert.equal(c1.evalResult.bodies.length, tc.expectBodies, `${tc.name}: evalResult.bodies.length mismatch`);
    assert.equal(Object.keys(c1.doc.bodies ?? {}).length, tc.expectBodies, `${tc.name}: doc.bodies count mismatch`);
    for (const b of c1.evalResult.bodies) {
      assert.ok(c1.doc.bodies?.[b.key], `${tc.name}: missing doc.bodies metadata for "${b.key}"`);
    }
    const vol1 = c1.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(Math.abs(vol1 - tc.expectVol) / tc.expectVol <= 1e-6, `${tc.name}: vol=${vol1} expected=${tc.expectVol}`);

    const fp = verifyBarocadRoundTripFixedPoint(tc.src, { strictBrep: true, requireExactTextFixedPoint: true });
    assert.equal(fp.ok, true, `${tc.name}: RT failed: ${fp.errors.join('; ')}\nD1:\n${fp.decompiled1}\nD2:\n${fp.decompiled2}`);
    assert.equal(fp.bodyCount, tc.expectBodies, `${tc.name}: fp.bodyCount mismatch`);
    assert.equal(fp.exactTextFixedPoint, true, `${tc.name}: exactTextFixedPoint=false`);
    assert.equal(fp.astLineCountDiff, 0, `${tc.name}: astLineCountDiff=${fp.astLineCountDiff}`);
    assert.ok(fp.volRelErr <= 1e-6 && fp.fixedPointVolRelErr <= 1e-6, `${tc.name}: volRelErr=${fp.volRelErr}`);
  }

  // Raw StudioDoc (no doc.bodies) with branched keep-translate + mirror(keep:false) preserves 2 bodies on decompile->recompile
  const seed = compileBarocad('box b_l size=[20, 20, 20] at=[-40, 0, 10]\nmirror b_r from b_l across yz keep=true');
  assert.equal(seed.ok, true);
  if (seed.ok) {
    const rawDoc = { ...seed.doc, bodies: undefined };
    const decRaw = decompileStudioDocToBarocad(rawDoc);
    assert.match(decRaw, /\bmirror\s+\w+\s+from\s+\w+\s+across\s+yz\s+keep=true\b/, decRaw);
    const recompiledRaw = compileBarocad(decRaw);
    assert.equal(recompiledRaw.ok, true, recompiledRaw.ok ? '' : recompiledRaw.errors.join('; '));
    if (recompiledRaw.ok) {
      assert.equal(recompiledRaw.evalResult.bodies.length, 2);
    }
  }
});

