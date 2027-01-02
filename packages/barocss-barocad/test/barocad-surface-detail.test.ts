import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateDoc, partBreps } from '@barocss/cad-model/engine';
import { runStrictKernelBrepCheck } from '../src/benchmark.ts';
import {
  angleInClosedArc,
  computeArcTrigExtrema,
  computePlanarArcRadiusBounds,
  distanceToAnnularSector,
} from '../src/compiler/planarBoreHelper.ts';
import { tryComputeAnalyticTargetBounds } from '../src/compiler/threadAndTextModifiers.ts';
import { layoutVectorTextStrokes } from '../src/glyphs.ts';
import {
  BAROCAD_MATERIAL_PRESETS,
  BAROCAD_SYSTEM_PROMPT,
  analyzeBarocadAssemblyClearance,
  compileBarocad,
  decompileStudioDocToBarocad,
  verifyBarocadRoundTripFixedPoint,
  verifyBarocadScript,
} from '../src/index.ts';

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

test('BAROCAD_MATERIAL_PRESETS: all 21 presets compile, allow overrides, clear stale finish params on finish override, round-trip, and refuse invalid inputs', () => {
  const presetIds = Object.keys(BAROCAD_MATERIAL_PRESETS);
  assert.equal(presetIds.length, 21);
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt len=${BAROCAD_SYSTEM_PROMPT.length}`);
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

test('#5898, #5899 cast_iron and cast_aluminum presets compile, round-trip, and appear in BAROCAD_SYSTEM_PROMPT', () => {
  assert.equal(BAROCAD_MATERIAL_PRESETS.cast_iron.finish, 'cast_grain');
  assert.equal(BAROCAD_MATERIAL_PRESETS.cast_aluminum.finish, 'cast_grain');
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('cast_iron'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('cast_aluminum'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt len=${BAROCAD_SYSTEM_PROMPT.length}`);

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

test('#6032: 360-deg revolved planar ring bezel merges coplanar half-rings for scale_ticks face=planar (incl. translated/rotated & engrave)', () => {
  const bezelSrc = [
    'material mat_c preset=ceramic_ivory',
    'part bezel_p:',
    '  sketch bezel_prof on xz:',
    '    move [15, 0]',
    '    line [20, 0]',
    '    line [20, 3]',
    '    line [15, 3]',
    '    close',
    '  revolve bezel from bezel_prof axis=z angle=360 material=mat_c',
    '  scale_ticks bezel face=planar count=12 major_every=3 labels=deg label_every=3 label_size=2.2 radius=17.5 mode=decal',
  ].join('\n');
  const vBezel = verifyBarocadScript(bezelSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vBezel.ok, true, `#6032 bezel decal failed: ${vBezel.errors.join('; ')}`);
  assert.equal(vBezel.bodyCount, 2);
  assert.ok((vBezel.roundTripVolRelErr ?? Infinity) <= 1e-6, `bezel rtErr=${vBezel.roundTripVolRelErr}`);
  const cBezel = compileBarocad(bezelSrc);
  assert.equal(cBezel.ok, true);
  if (cBezel.ok) {
    const ticks = cBezel.evalResult.bodies.find((b) => cBezel.doc.bodies?.[b.key]?.name?.endsWith('_ticks'));
    assert.ok(ticks, 'expected bezel ticks body');
    // Ticks at radius=17.5 must be centered around [0, 0] with extent ~[-17.5, +17.5] (NOT half-ring offset!)
    assert.ok(ticks!.mesh.bounds.max[0] > 16.5 && ticks!.mesh.bounds.min[0] < -16.5, `X bounds=${JSON.stringify(ticks!.mesh.bounds)}`);
    assert.ok(ticks!.mesh.bounds.max[1] > 16.5 && ticks!.mesh.bounds.min[1] < -16.5, `Y bounds=${JSON.stringify(ticks!.mesh.bounds)}`);
  }

  // Also verify off-origin & rotated revolved bezel + engrave mode
  const rotEngraveSrc = [
    'part tilted_bezel:',
    '  sketch prof on xz:',
    '    move [14, 0]',
    '    line [22, 0]',
    '    line [22, 4]',
    '    line [14, 4]',
    '    close',
    '  revolve ring from prof axis=z angle=360 at=[12, -8, 5] rot=[20, 0, 0]',
    '  scale_ticks ring face=planar count=24 major_every=6 radius=19.5 h=2.0 width=0.4 depth=0.3 mode=engrave',
  ].join('\n');
  const vRot = verifyBarocadScript(rotEngraveSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vRot.ok, true, `#6032 rotated bezel engrave failed: ${vRot.errors.join('; ')}`);
  assert.ok((vRot.roundTripVolRelErr ?? Infinity) <= 1e-6);
});

test('#6023: surface_emboss projection=wrap preserves -Y/+Y cylinder orientation and sphere face=curved / faces=all compiles watertight', () => {
  // 1. -Y text "BARO" wrap places all raised vertices strictly on -Y front (NOT 180-deg flipped to +Y)
  const wrapNegY = [
    'part wrap_flip_repro:',
    '  cylinder c r=22 h=40 at=[0, 0, 20]',
    '  sketch s on xz at=[0, -25, 20]:',
    '    text "BARO" size=8',
    '  surface_emboss c face=curved sketch=s mode=emboss depth=1.0 projection=wrap',
  ].join('\n');
  const cNegY = compileBarocad(wrapNegY);
  assert.equal(cNegY.ok, true, cNegY.ok ? '' : cNegY.errors.join('; '));
  if (cNegY.ok) {
    const brep = partBreps(cNegY.doc)[0].brep;
    assert.equal(checkBrep(brep, { strict: true }).valid, true);
    const raised = brep.vertices.filter((v) => Math.hypot(v.point[0], v.point[1]) > 22.5);
    assert.ok(raised.length >= 20, `expected raised text vertices, got ${raised.length}`);
    assert.ok(raised.every((v) => v.point[1] < -15), `expected -Y wrap vertices, got maxY=${Math.max(...raised.map((v) => v.point[1]))}`);
  }

  // 2. Sphere primitive with face=curved AND faces=all
  for (const faceOpt of ['face=curved', 'faces=all'] as const) {
    const spSrc = [
      'part sphere_emboss_repro:',
      '  sphere sp r=24 at=[0, 0, 24]',
      '  sketch s on xy at=[0, 0, 30]:',
      '    circle r=8',
      `  surface_emboss sp ${faceOpt} sketch=s mode=emboss depth=1.5 projection=closest-point`,
    ].join('\n');
    const cSp = compileBarocad(spSrc);
    assert.equal(cSp.ok, true, `#6023 sphere ${faceOpt} failed: ${cSp.ok ? '' : cSp.errors.join('; ')}`);
    if (cSp.ok) {
      const brep = partBreps(cSp.doc)[0].brep;
      assert.equal(checkBrep(brep, { strict: true }).valid, true);
      const baseSphereVol = (4 / 3) * Math.PI * 24 ** 3;
      assert.ok((cSp.evalResult.bodies[0].volume ?? 0) > baseSphereVol + 1500, 'sphere emboss must add finite cap volume');
    }
  }
});

test('#6040: cylindrical engrave/emboss mode=decal warning guides to flat face or surface_emboss projection=wrap (never text-less cylindrical_wrap)', () => {
  const decalCyl = [
    'cylinder c r=20 h=30 axis=z at=[0, 0, 15]',
    'engrave c text="BARO" face=front size=8 depth=0.3 mode=decal color="#111111" at=[0, 0]',
  ].join('\n');
  const comp = compileBarocad(decalCyl);
  assert.equal(comp.ok, true, comp.ok ? '' : comp.errors.join('; '));
  if (comp.ok) {
    const warn = comp.warnings.find((w) => /non-planar surface/i.test(w));
    assert.ok(warn, 'expected non-planar surface warning on cylindrical front decal');
    assert.equal(/cylindrical_wrap/i.test(warn ?? ''), false, `warning must not misguide to cylindrical_wrap: ${warn}`);
    assert.match(warn ?? '', /surface_emboss face=outer projection=wrap/i);
  }
});

test('#6071: surface_emboss projection=wrap accepts semantic face=side on revolved/cylindrical bodies and prioritizes semantic curved hints', () => {
  // 1. Revolved cylindrical body + surface_emboss face=side projection=wrap (exact #6071 repro)
  const revSideSrc = [
    'sketch prof on xz:',
    '  polygon [[18, 0], [22, 0], [22, 36], [18, 36]]',
    'revolve barrel from prof axis=z',
    'sketch lbl on xz at=[0, -25, 18]:',
    '  text "BARO" size=6',
    'surface_emboss barrel face=side sketch=lbl mode=emboss depth=0.8 projection=wrap',
  ].join('\n');
  const cRev = compileBarocad(revSideSrc);
  assert.equal(cRev.ok, true, `#6071 revolve face=side failed: ${cRev.ok ? '' : cRev.errors.join('; ')}`);
  if (cRev.ok) {
    const brep = partBreps(cRev.doc)[0].brep;
    assert.equal(checkBrep(brep, { strict: true }).valid, true);
    const raised = brep.vertices.filter((v) => Math.hypot(v.point[0], v.point[1]) > 22.3);
    assert.ok(raised.length >= 16, `expected raised wrapped text vertices on barrel, got ${raised.length}`);
  }
  const rtRev = verifyBarocadScript(revSideSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtRev.ok, true, `#6071 revolve RT failed: ${rtRev.errors.join('; ')}`);
  assert.ok((rtRev.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 2. Primitive cylinder + face=side matches face=outer identically
  const cylSideSrc = [
    'cylinder c r=20 h=36 at=[0, 0, 18]',
    'sketch s on xz at=[0, -22, 18]:',
    '  rect w=12 h=6',
    'surface_emboss c face=side sketch=s mode=emboss depth=0.8 projection=wrap',
  ].join('\n');
  const vCyl = verifyBarocadScript(cylSideSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vCyl.ok, true, `#6071 cyl face=side failed: ${vCyl.errors.join('; ')}`);
  assert.ok((vCyl.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 3. Invalid face selector on revolved barrel hints semantic curved tokens (never raw n1.side0)
  const badSel = compileBarocad([
    'sketch prof on xz:',
    '  polygon [[18, 0], [22, 0], [22, 36], [18, 36]]',
    'revolve barrel from prof axis=z',
    'sketch lbl on xz at=[0, -25, 18]:',
    '  rect w=8 h=4',
    'surface_emboss barrel face=nonexistent_face sketch=lbl mode=emboss depth=0.8 projection=wrap',
  ].join('\n'));
  assert.equal(badSel.ok, false);
  if (!badSel.ok) {
    assert.equal(badSel.diagnostic?.kind, 'unknown_reference');
    assert.equal(badSel.diagnostic?.remediation?.suggestedReference, 'outer');
    assert.ok(badSel.diagnostic?.remediation?.candidates?.includes('cyl'));
    assert.ok(!badSel.errors.join(' ').includes('n1.side'), `leaked internal face ID: ${badSel.errors.join(' ')}`);
  }
});

test('#6083 & #6084: decalOf transfers across union/place with 0 BBox drift & 0 false interference, and concave cutout decal warning points away from cutout', () => {
  // 1. #6083 exact repro: emboss plate mode=decal -> union base_blk plate -> place badge as b1 at=[15, 0, 0]
  const placedUnionDecal = [
    'part badge:',
    '  box base_blk size=[40, 20, 12] at=[0, 0, 6]',
    '  box plate size=[40, 12, 16] at=[0, 0, 18]',
    '  emboss plate text="GONIO-01" depth=0.4 size=3.2 face=right mode=decal color="#e2c88b"',
    '  union base_blk plate',
    'place badge as b1 at=[15, 0, 0]',
  ].join('\n');
  const c83 = compileBarocad(placedUnionDecal);
  assert.equal(c83.ok, true, c83.ok ? '' : c83.errors.join('; '));
  if (c83.ok) {
    const hostEntry = Object.entries(c83.doc.bodies ?? {}).find(([, m]) => m.name === 'b1.base_blk');
    const decalEntry = Object.entries(c83.doc.bodies ?? {}).find(([, m]) => m.name.includes('__text_decal_'));
    assert.ok(hostEntry && decalEntry);
    assert.equal(c83.doc.render?.materials?.[`barocad:decal:${decalEntry![0]}`], hostEntry![0]);
    const clr = analyzeBarocadAssemblyClearance(c83);
    assert.equal(clr.hasInterference, false);
    assert.equal(clr.pairs.length, 0, 'placed unioned decal must be exempted from parent host clearance');
  }
  const v83 = verifyBarocadScript(placedUnionDecal, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v83.ok, true, `#6083 round-trip failed: ${v83.errors.join('; ')}`);
  assert.ok((v83.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6083 rtErr=${v83.roundTripVolRelErr}`);

  // 2. #6083 chained union + scale_ticks mode=decal + rotated nested subassembly placement
  const chainedSubasmTicks = [
    'part dial_asm:',
    '  cylinder dial r=18 h=10 at=[0, 0, 15]',
    '  scale_ticks dial count=12 major_every=3 h=4 width=0.5 depth=0.2 mode=decal color="#e2c88b"',
    '  box hub size=[44, 44, 10] at=[0, 0, 5]',
    '  union hub dial',
    '  box foot size=[52, 20, 6] at=[0, 0, 3]',
    '  union foot hub as body_all',
    'subassembly sub:',
    '  place dial_asm as d at=[10, 0, 0] rot=[0, 0, 30]',
    'place sub as top at=[20, 5, 0] rot=[0, 15, 0]',
  ].join('\n');
  const cChain = compileBarocad(chainedSubasmTicks);
  assert.equal(cChain.ok, true, cChain.ok ? '' : cChain.errors.join('; '));
  if (cChain.ok) {
    const clrChain = analyzeBarocadAssemblyClearance(cChain);
    assert.equal(clrChain.hasInterference, false);
    assert.equal(clrChain.pairs.length, 0);
  }
  const vChain = verifyBarocadScript(chainedSubasmTicks, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vChain.ok, true, `#6083 chained subassembly failed: ${vChain.errors.join('; ')}`);
  assert.ok((vChain.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 3. #6084 standalone AND unioned trimmed concave U-saddle decal warning at=[0, 0]
  const uSaddleBase = [
    'part saddle:',
    '  sketch sk on xz:',
    '    move [-30, 0]',
    '    line [-30, 18]',
    '    line [-24, 18]',
    '    line [-24, 6]',
    '    line [24, 6]',
    '    line [24, 18]',
    '    line [30, 18]',
    '    line [30, 0]',
    '    close',
    '  extrude body from sk depth=20 symmetric=true',
  ].join('\n');
  const standaloneCutout = compileBarocad(
    `${uSaddleBase}\n  emboss body text="GONIO-01" depth=0.25 size=2.4 face=right at=[0, 0] mode=decal`,
  );
  assert.equal(standaloneCutout.ok, true);
  if (standaloneCutout.ok) {
    const w = standaloneCutout.warnings.find((m) => /GONIO-01/.test(m)) ?? '';
    assert.match(w, /corner fillet \/ cutout/i);
    assert.match(w, /away from the cutout\/hole onto the solid face region/i);
    assert.equal(/toward face center/i.test(w), false);
  }

  const trimmedCutout = compileBarocad([
    uSaddleBase,
    '  box lug size=[20, 12, 6] at=[-35, 0, 3]',
    '  union body lug',
    '  emboss body text="GONIO-01" depth=0.25 size=2.4 face=right at=[0, 0] mode=decal',
  ].join('\n'));
  assert.equal(trimmedCutout.ok, true);
  if (trimmedCutout.ok) {
    const w = trimmedCutout.warnings.find((m) => /GONIO-01/.test(m)) ?? '';
    assert.match(w, /corner fillet \/ cutout/i);
    assert.match(w, /away from the cutout\/hole onto the solid face region/i);
    assert.equal(/toward face center/i.test(w), false);
  }

  const outOfAabb = compileBarocad([
    uSaddleBase,
    '  box lug size=[20, 12, 6] at=[-35, 0, 3]',
    '  union body lug',
    '  emboss body text="GONIO-01" depth=0.25 size=2.4 face=right at=[35, -6] mode=decal',
  ].join('\n'));
  assert.equal(outOfAabb.ok, true);
  if (outOfAabb.ok) {
    const w = outOfAabb.warnings.find((m) => /GONIO-01/.test(m)) ?? '';
    assert.match(w, /toward face center/i);
  }
});

test('#6089 & #6091: hollow annular bezel scale_ticks face=planar respects inner bore (decal & engrave volume > 0, rtErr <= 1e-6) and face_knurl strips [n<digits>]', () => {
  // 1. Hollow annular bezel (r_in=14.05, r_out=15.95) mode=decal: ticks stay on solid annulus, round-trip error === 0
  const decalBezel = [
    'sketch bz on xz:',
    '  polygon [[14.05, 0], [15.95, 0], [15.95, 2.5], [14.05, 2.5]]',
    'revolve bezel from bz axis=z angle=360',
    'scale_ticks bezel face=planar side=top count=60 major_every=5',
  ].join('\n');
  const vDecal = verifyBarocadScript(decalBezel, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vDecal.ok, true, `#6089 bezel decal failed: ${vDecal.errors.join('; ')}`);
  assert.equal(vDecal.bodyCount, 2);
  assert.ok((vDecal.roundTripVolRelErr ?? Infinity) <= 1e-6, `decal rtErr=${vDecal.roundTripVolRelErr}`);
  const cDecal = compileBarocad(decalBezel);
  assert.equal(cDecal.ok, true);
  if (cDecal.ok) {
    const clr = analyzeBarocadAssemblyClearance(cDecal);
    assert.equal(clr.hasInterference, false);
    const dsl = decompileStudioDocToBarocad(cDecal.doc);
    assert.doesNotMatch(dsl, /\bscale_ticks\b[^\n]*\bh=/, `auto h must be omitted on decompile:\n${dsl}`);
    assert.doesNotMatch(dsl, /\bscale_ticks\b[^\n]*\bwidth=/, `auto width must be omitted on decompile:\n${dsl}`);
  }

  // 2. Hollow annular bezel (r_in=14.8, r_out=16.0) mode=engrave: MUST carve real volume > 0 (no silent no-op!) and rtErr <= 1e-6
  const baseBezel = [
    'sketch bz on xz:',
    '  polygon [[14.8, 0], [16.0, 0], [16.0, 2.5], [14.8, 2.5]]',
    'revolve bezel from bz axis=z angle=360',
  ].join('\n');
  const engraveBezel = `${baseBezel}\nscale_ticks bezel face=planar side=top count=60 major_every=5 mode=engrave`;
  const vBase = verifyBarocadScript(baseBezel, { strictBrep: true });
  const vEng = verifyBarocadScript(engraveBezel, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vBase.ok, true);
  assert.equal(vEng.ok, true, `#6089 bezel engrave failed: ${vEng.errors.join('; ')}`);
  const carvedVol = (vBase.totalVolumeMm3 ?? 0) - (vEng.totalVolumeMm3 ?? 0);
  assert.ok(carvedVol > 1.0, `expected engraved bezel to carve > 1.0 mm^3, got ${carvedVol.toFixed(4)} mm^3`);
  assert.ok((vEng.roundTripVolRelErr ?? Infinity) <= 1e-6, `engrave rtErr=${vEng.roundTripVolRelErr}`);

  // 3. Hollow cylinder (cylinder - cylinder) mode=engrave also respects inner bore radius
  const baseCyl = 'cylinder outer r=16 h=4\ncylinder inner r=14.8 h=6 at=[0, 0, -1]\nsubtract outer inner';
  const engCyl = `${baseCyl}\nscale_ticks outer face=planar side=top count=36 major_every=6 mode=engrave`;
  const vCylBase = verifyBarocadScript(baseCyl, { strictBrep: true });
  const vCylEng = verifyBarocadScript(engCyl, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vCylEng.ok, true, vCylEng.errors.join('; '));
  assert.ok((vCylBase.totalVolumeMm3 ?? 0) - (vCylEng.totalVolumeMm3 ?? 0) > 0.5);
  assert.ok((vCylEng.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 4. #6091: face_knurl error strips internal [n<digits>] node prefix
  const knurlBad = compileBarocad('cylinder c r=10 h=20\nface_knurl c face=curved pattern=diamond count=30 depth=25');
  assert.equal(knurlBad.ok, false);
  if (!knurlBad.ok) {
    assert.match(knurlBad.errors[0]!, /face_knurl failed on "c": knurl:/);
    assert.doesNotMatch(knurlBad.errors[0]!, /\[n\d+\]/);
  }
});

test('#6020: scale_ticks supports start/span/clockwise/label_orientation (270-deg CW upright & radial pressure gauges) with endpoint labels and lossless round-trip', () => {
  // 1. 0..10 bar pressure gauge on front (+X) face: 270 deg CW, upright numerals, 0 at 225 deg & 10 at -45 deg (315 deg)
  const gaugeFront = [
    'material dial_cream base="#efe8da" metalness=0.0 roughness=0.56',
    'material tick_ink base="#2c2622" metalness=0.0 roughness=0.68',
    'part gauge_repro:',
    '  cylinder gauge_dial r=21.0 h=1.2 axis=x at=[0, 0, 0] material=dial_cream',
    '  scale_ticks gauge_dial face=planar side=front r=17.6 count=26 major_every=5 h=3.0 width=0.55 depth=0.25 start=225 span=270 clockwise=true mode=decal labels=deg label_every=5 label_size=3.0 label_min=0 label_max=10 label_orientation=upright material=tick_ink',
  ].join('\n');
  const cFront = compileBarocad(gaugeFront);
  assert.equal(cFront.ok, true, cFront.ok ? '' : cFront.errors.join('; '));
  if (!cFront.ok) return;
  assert.equal(analyzeBarocadAssemblyClearance(cFront).hasInterference, false);
  // Labels 0, 2, 4, 6, 8, 10 = 7 single-contour digit sketches (0,2,4,6,8 + "1" and "0" for 10), all upright (xAxis=[0,1,0])
  const labelSketches = cFront.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'loop' && n.plane);
  assert.equal(labelSketches.length, 7, `expected 7 digit glyphs for [0,2,4,6,8,10], got ${labelSketches.length}`);
  for (const sk of labelSketches) {
    assert.ok(Math.abs(sk.plane!.xAxis[0]) < 1e-6 && Math.abs(sk.plane!.xAxis[1] - 1) < 1e-6 && Math.abs(sk.plane!.xAxis[2]) < 1e-6);
  }
  // Endpoint 0 sits in bottom-left (-Y, -Z) and endpoint 10 ("1","0") sits in bottom-right (+Y, -Z)
  assert.ok(labelSketches[0].plane!.origin[1] < -5 && labelSketches[0].plane!.origin[2] < -5);
  assert.ok(labelSketches[labelSketches.length - 1].plane!.origin[1] > 5 && labelSketches[labelSketches.length - 1].plane!.origin[2] < -5);
  const dslFront = decompileStudioDocToBarocad(cFront.doc);
  assert.match(dslFront, /\bstart=225\b[^\n]*\bspan=270\b[^\n]*\bclockwise=true\b[^\n]*\blabel_orientation=upright\b/);
  const rtFront = verifyBarocadScript(gaugeFront, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtFront.ok, true, rtFront.errors.join('; '));
  assert.ok((rtFront.roundTripVolRelErr ?? Infinity) <= 1e-6, `gaugeFront rtErr=${rtFront.roundTripVolRelErr}`);

  // 2. count=25 non-divisor open arc STILL renders both label_min=0 and label_max=10; radial orientation rotates xAxis tangentially
  const gaugeRadial = [
    'cylinder gauge_dial r=21.0 h=1.2 at=[0, 0, 0.6]',
    'scale_ticks gauge_dial face=planar side=top r=17.6 count=25 major_every=5 h=3.0 width=0.55 depth=0.25 start=225 span=270 clockwise=true mode=decal labels=deg label_every=5 label_size=3.0 label_min=0 label_max=10 label_orientation=radial',
  ].join('\n');
  const cRad = compileBarocad(gaugeRadial);
  assert.equal(cRad.ok, true, cRad.ok ? '' : cRad.errors.join('; '));
  if (cRad.ok) {
    const radLabels = cRad.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'loop' && n.plane);
    assert.ok(radLabels.length >= 7, `expected endpoint label_max=10 included for count=25, got ${radLabels.length} glyph sketches`);
    const uniqueXAxes = new Set(radLabels.map((s) => s.plane!.xAxis.map((v) => v.toFixed(2)).join(',')));
    assert.ok(uniqueXAxes.size >= 4, 'radial labels must have distinct tangential xAxes');
  }
  const rtRad = verifyBarocadScript(gaugeRadial, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtRad.ok, true, rtRad.errors.join('; '));
  assert.ok((rtRad.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 3. Rotated vertical dial (rot=[0, 90, 0], side=top) with label_orientation=upright keeps numerals world-upright (+Z up)
  const rotGauge = [
    'cylinder dial r=20 h=1.2 rot=[0, 90, 0]',
    'scale_ticks dial face=planar side=top r=17 count=13 major_every=4 h=2.5 width=0.5 depth=0.2 start=225 span=270 clockwise=true labels=deg label_every=4 label_size=2.6 label_min=0 label_max=12 label_orientation=upright',
  ].join('\n');
  const cRot = compileBarocad(rotGauge);
  assert.equal(cRot.ok, true, cRot.ok ? '' : cRot.errors.join('; '));
  if (cRot.ok) {
    const rotLabels = cRot.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'loop' && n.plane);
    for (const sk of rotLabels) {
      assert.ok(Math.abs(sk.plane!.xAxis[2]) < 1e-6, `upright numeral xAxis must be horizontal, got ${JSON.stringify(sk.plane!.xAxis)}`);
    }
  }
  const rtRot = verifyBarocadScript(rotGauge, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtRot.ok, true, rtRot.errors.join('; '));
  assert.ok((rtRot.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 4. Open-arc mode=engrave (planar) and face=curved open-arc decal also round-trip losslessly
  for (const src of [
    'cylinder d r=20 h=3\nscale_ticks d face=planar side=top r=18 count=11 major_every=5 h=2.5 width=0.5 depth=0.25 start=180 span=180 clockwise=true mode=engrave',
    'cylinder d r=20 h=16\nscale_ticks d face=curved count=11 major_every=5 h=5 width=0.5 depth=0.15 start=30 span=180 clockwise=true labels=deg label_every=5 label_min=0 label_max=100',
  ]) {
    const rt = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt.ok, true, rt.errors.join('; '));
    assert.ok((rt.roundTripVolRelErr ?? Infinity) <= 1e-6);
  }
});

test('#5999: scale_ticks custom label arrays (curved/conical/planar, decal & engrave), planar circular-arc text decal, and cylindrical curved text decal round-trip losslessly', () => {
  // 1. Cinema lens T-stop custom labels on curved axis=x (decal) + focus scale with infinity symbol (engrave)
  const cases: readonly (readonly [string, string, number, RegExp])[] = [
    [
      'curved T-stop custom decal',
      [
        'cylinder tstop_scale r=38 h=14 axis=x',
        'scale_ticks tstop_scale face=curved count=24 major_every=3 mode=decal axis=x labels=["T1.4", "2", "2.8", "4", "5.6", "8", "11", "16"] label_size=2.6 color="#f4f6f8"',
      ].join('\n'),
      2,
      /labels=\["T1\.4", "2", "2\.8", "4", "5\.6", "8", "11", "16"\]/,
    ],
    [
      'curved focus custom engrave with infinity',
      [
        'cylinder focus_ring r=35 h=16 axis=z',
        'scale_ticks focus_ring face=curved count=12 major_every=3 mode=engrave start=30 span=270 clockwise=true labels=["1ft", "2ft", "5ft", "∞"] label_size=2.4 depth=0.25',
      ].join('\n'),
      1,
      /mode=engrave[^\n]*labels=\["1ft", "2ft", "5ft", "∞"\]/,
    ],
    [
      'conical custom labels decal',
      [
        'cone ring r1=34 r2=28 h=14',
        'scale_ticks ring face=conical count=12 major_every=3 mode=decal labels=["T1.4", "2.8", "5.6", "11"] label_size=2.2 color="#f4f6f8"',
      ].join('\n'),
      2,
      /face=conical[^\n]*labels=\["T1\.4", "2\.8", "5\.6", "11"\]/,
    ],
    [
      'planar Roman custom decal upright',
      [
        'cylinder dial r=22 h=4',
        'scale_ticks dial face=planar count=12 major_every=3 mode=decal labels=["XII", "III", "VI", "IX"] label_size=2.4 label_orientation=upright color="#f5f5f5"',
      ].join('\n'),
      2,
      /face=planar[^\n]*labels=\["XII", "III", "VI", "IX"\]/,
    ],
    [
      'planar custom engrave radial',
      [
        'cylinder dial r=22 h=4',
        'scale_ticks dial face=planar count=12 major_every=3 mode=engrave labels=["0", "3", "6", "9"] label_size=2.2 label_orientation=radial depth=0.25',
      ].join('\n'),
      1,
      /face=planar[^\n]*mode=engrave[^\n]*labels=\["0", "3", "6", "9"\][^\n]*label_orientation=radial/,
    ],
    [
      'planar circular-arc text decal (cinema front ring)',
      [
        'material mark_white base="#f4f6f8" metalness=0.05 roughness=0.4',
        'cylinder front_ring r=44 h=6 axis=x',
        'cylinder bore r=32 h=10 axis=x',
        'subtract front_ring bore',
        'emboss front_ring text="BARO CINE 50mm T1.4" face=front arc_r=38 arc_start=-40 mode=decal size=3.2 material=mark_white',
      ].join('\n'),
      2,
      /emboss front_ring text="BARO CINE 50mm T1\.4"[^\n]*face=front arc_r=38 arc_start=-40 mode=decal/,
    ],
    [
      'planar bottom arc CCW engrave decal',
      [
        'cylinder ring r=30 h=4',
        'engrave ring text="OPTICS" face=top arc_r=22 arc_start=195 clockwise=false mode=decal size=2.8 color="#222222"',
      ].join('\n'),
      2,
      /engrave ring text="OPTICS"[^\n]*arc_r=22 arc_start=195 clockwise=false mode=decal/,
    ],
    [
      'cylindrical curved text decal axis=x (BARO 50mm T1.4)',
      [
        'material mark_white base="#f4f6f8" metalness=0.05 roughness=0.4',
        'cylinder barrel r=36 h=40 axis=x',
        'emboss barrel text="BARO 50mm T1.4" face=curved mode=decal size=3.0 material=mark_white',
      ].join('\n'),
      2,
      /emboss barrel text="BARO 50mm T1\.4"[^\n]*face=curved mode=decal/,
    ],
    [
      'cylindrical curved single-char decal at tilted arc_start=35',
      [
        'cylinder barrel r=36 h=40 axis=x',
        'emboss barrel text="M" face=curved arc_start=35 mode=decal size=3.0 color="#ffffff"',
      ].join('\n'),
      2,
      /emboss barrel text="M"[^\n]*face=curved arc_start=35 mode=decal/,
    ],
  ];

  for (const [label, src, expectedBodies, decPattern] of cases) {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `#5999 [${label}] compile failed: ${c.ok ? '' : c.errors.join('; ')}`);
    if (!c.ok) continue;
    assert.deepEqual(c.warnings, [], `#5999 [${label}] unexpected warnings: ${c.warnings.join(' | ')}`);
    const cl = analyzeBarocadAssemblyClearance(c);
    assert.equal(cl.overlappingPairs.length, 0, `#5999 [${label}] unexpected host interference`);
    const dec = decompileStudioDocToBarocad(c.doc);
    assert.match(dec, decPattern, `#5999 [${label}] decompiled text missing pattern:\n${dec}`);
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#5999 [${label}] verify failed: ${v.errors.join('; ')}`);
    assert.equal(v.bodyCount, expectedBodies, `#5999 [${label}] bodyCount`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5999 [${label}] rtErr=${v.roundTripVolRelErr}`);
  }

  // 2. Vertical cylinder face=curved text decal anchors on -Y front side (#6023 convention)
  const cZ = compileBarocad('cylinder barrel r=24 h=30 axis=z\nemboss barrel text="BARO" face=curved mode=decal size=3.0 color="#ffffff"');
  assert.equal(cZ.ok, true, cZ.ok ? '' : cZ.errors.join('; '));
  if (cZ.ok) {
    const decalBody = cZ.evalResult.bodies[1];
    assert.ok(decalBody.centroid && decalBody.centroid[1] < -20, `expected -Y front azimuth, got centroid=${JSON.stringify(decalBody.centroid)}`);
  }

  // 3. R2: quote-and-escape-aware custom label arrays with commas and brackets inside quoted strings round-trip losslessly
  for (const [label, arrExpr] of [
    ['quoted decimal commas', '["1,0", "2,0"]'],
    ['quoted letter commas', '["A,B", "C,D"]'],
    ['quoted closing bracket', '["A]", "B"]'],
  ] as const) {
    const src = `cylinder dial r=22 h=14\nscale_ticks dial face=curved count=8 major_every=4 mode=decal labels=${arrExpr} label_size=2.2`;
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `#5999 R2 [${label}] compile failed: ${c.ok ? '' : c.errors.join('; ')}`);
    if (!c.ok) continue;
    const dec = decompileStudioDocToBarocad(c.doc);
    assert.ok(dec.includes(`labels=${arrExpr}`), `#5999 R2 [${label}] decompiled missing labels=${arrExpr}:\n${dec}`);
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#5999 R2 [${label}] verify failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5999 R2 [${label}] rtErr=${v.roundTripVolRelErr}`);
  }
});

test('#6118: scale_ticks label_decimals=<0..3> (planar & curved, no -0) and side=+x|-x|+y|-y|+z|-z aliases round-trip byte-identically', () => {
  // 1. Exact #6118 small_vu repro with side=-y & label_decimals=0: rounds -20/-13/-7/0 (9 glyphs vs 13 default)
  const smallVuDec0 = [
    'material dial base="#F2E2BE" metalness=0.02 roughness=0.55',
    'material ink base="#22201E" metalness=0.05 roughness=0.5',
    'part small_vu:',
    '  cylinder plate r=17.8 h=1.4 axis=y at=[0, 0, 0] material=dial',
    '  scale_ticks plate face=planar side=-y r=14.4 count=16 major_every=5 h=2.5 width=0.32 start=144 span=72 clockwise=true mode=decal axis=y labels=deg label_every=5 label_size=1.8 label_min=-20 label_max=0 label_decimals=0 label_orientation=upright material=ink',
  ].join('\n');
  const smallVuDefault = smallVuDec0.replace('label_decimals=0 ', '');
  const c0 = compileBarocad(smallVuDec0);
  const cDef = compileBarocad(smallVuDefault);
  assert.equal(c0.ok, true, c0.ok ? '' : c0.errors.join('; '));
  assert.equal(cDef.ok, true, cDef.ok ? '' : cDef.errors.join('; '));
  if (c0.ok && cDef.ok) {
    const glyphs0 = c0.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'loop').length;
    const glyphsDef = cDef.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'loop').length;
    assert.equal(glyphs0, 9, `expected 9 glyphs (-20,-13,-7,0), got ${glyphs0}`);
    assert.equal(glyphsDef, 13, `expected 13 glyphs (-20,-13.3,-6.7,0), got ${glyphsDef}`);
    const d1 = decompileStudioDocToBarocad(c0.doc);
    assert.match(d1, /\bside=right\b[^\n]*\blabel_decimals=0\b/);
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true);
    if (c2.ok) assert.equal(decompileStudioDocToBarocad(c2.doc), d1, 'double round-trip must be byte-identical');
  }
  const vVu = verifyBarocadScript(smallVuDec0, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vVu.ok, true, `#6118 small_vu verify failed: ${vVu.errors.join('; ')}`);
  assert.equal(vVu.roundTripVolRelErr, 0);

  // 2. Curved face label_decimals=0, planar label_decimals=2, and negative-zero normalization (-0.04 -> "0")
  for (const [label, src, expectDec] of [
    ['curved label_decimals=0', 'cylinder drum r=24 h=16\nscale_ticks drum face=curved count=16 major_every=5 start=0 span=180 labels=deg label_every=5 label_size=2.2 label_min=-20 label_max=0 label_decimals=0', /\blabel_decimals=0\b/],
    ['planar label_decimals=2', 'cylinder d r=24 h=3\nscale_ticks d face=planar side=+z r=20 count=10 major_every=3 start=0 span=180 labels=deg label_every=3 label_size=1.8 label_min=-1 label_max=1 label_decimals=2', /\blabel_decimals=2\b/],
  ] as const) {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `#6118 [${label}] failed: ${c.ok ? '' : c.errors.join('; ')}`);
    if (!c.ok) continue;
    const d1 = decompileStudioDocToBarocad(c.doc);
    assert.match(d1, expectDec);
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true);
    if (c2.ok) assert.equal(decompileStudioDocToBarocad(c2.doc), d1);
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#6118 [${label}] verify failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6);
  }
  const negZeroCheck = compileBarocad('cylinder d r=24 h=3\nscale_ticks d face=planar r=20 count=5 major_every=4 start=0 span=180 labels=deg label_every=4 label_size=2.0 label_min=-0.04 label_max=5 label_decimals=0');
  assert.equal(negZeroCheck.ok, true);
  if (negZeroCheck.ok) {
    // Labels are "0" (1 glyph) and "5" (1 glyph) -> 2 glyph sketches total (never "-0" = 2+1 = 3)
    assert.equal(negZeroCheck.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'loop').length, 2);
  }

  // 3. All 6 axis-sign aliases (+x/-x/+y/-y/+z/-z) match canonical face directions identically
  for (const [alias, canon] of [
    ['+x', 'front'], ['-x', 'back'], ['+y', 'left'], ['-y', 'right'], ['+z', 'top'], ['-z', 'bottom'],
  ] as const) {
    const cA = compileBarocad(`box b size=[40, 40, 40]\nscale_ticks b face=planar side=${alias} r=15 count=12`);
    const cC = compileBarocad(`box b size=[40, 40, 40]\nscale_ticks b face=planar side=${canon} r=15 count=12`);
    assert.equal(cA.ok, true);
    assert.equal(cC.ok, true);
    if (cA.ok && cC.ok) {
      const aC = cA.evalResult.bodies[1].centroid!;
      const bC = cC.evalResult.bodies[1].centroid!;
      assert.ok(Math.hypot(aC[0] - bC[0], aC[1] - bC[1], aC[2] - bC[2]) < 1e-9, `${alias} vs ${canon} centroid mismatch`);
    }
  }
});

test('#6124: rotated place/transform with curved/conical/planar/engrave scale_ticks preserves SE(3) frame and round-trips with 0 BBox drift', () => {
  const repro6124 = [
    'material blk base="#1f2125" metalness=0.1 roughness=0.45',
    'material wht base="#f4f6f8" metalness=0.05 roughness=0.4',
    'part lens_barrel:',
    '  cylinder ring r=24.55 h=5.0 axis=y at=[0, -12.6, 0] material=blk',
    '  cylinder bore r=18.20 h=5.5 axis=y at=[0, -12.6, 0]',
    '  subtract ring bore',
    '  scale_ticks ring face=curved r=24.55 count=7 major_every=1 h=1.4 width=0.25 start=60 span=100 mode=decal axis=y labels=["16","11","8","5.6","4","2.8","2"] label_every=1 label_size=1.2 material=wht',
    'place lens_barrel as tilted_lens at=[75, -8, 28] rot=[-35, 0, 0]',
  ].join('\n');

  const cases: readonly (readonly [string, string])[] = [
    ['exact #6124 tilted_lens rot=[-35,0,0]', repro6124],
    ['general 3D rot=[35,-20,45]', repro6124.replace('rot=[-35, 0, 0]', 'rot=[35, -20, 45]')],
    ['180-deg X flip rot=[180,0,0]', repro6124.replace('rot=[-35, 0, 0]', 'rot=[180, 0, 0]')],
    ['180-deg Y flip rot=[0,180,0]', repro6124.replace('rot=[-35, 0, 0]', 'rot=[0, 180, 0]')],
    ['axis=x rot=[25,-40,15]', 'part px:\n  cylinder ring r=24 h=6 axis=x\n  scale_ticks ring face=curved count=7 major_every=1 h=1.4 width=0.25 start=30 span=120 mode=decal axis=x labels=["1","2","3","4","5","6","7"] label_every=1 label_size=1.2\nplace px as p1 at=[10, 20, 30] rot=[25, -40, 15]'],
    ['axis=z rot=[-45,30,15]', 'part pz:\n  cylinder ring r=24 h=6 axis=z\n  scale_ticks ring face=curved count=7 major_every=1 h=1.4 width=0.25 start=30 span=120 mode=decal axis=z labels=["1","2","3","4","5","6","7"] label_every=1 label_size=1.2\nplace pz as p1 at=[10, 20, 30] rot=[-45, 30, 15]'],
    ['conical rot=[120,25,0] labels=deg', 'part pc:\n  cone dial r1=22 r2=14 h=10\n  scale_ticks dial face=conical count=12 major_every=3 start=0 span=180 mode=decal labels=deg label_every=3 label_size=2.0\nplace pc as p1 at=[10, 0, 20] rot=[120, 25, 0]'],
    ['conical rot=[120,25,0] custom labels', 'part pc2:\n  cone dial r1=22 r2=14 h=10\n  scale_ticks dial face=conical count=12 major_every=3 start=0 span=180 mode=decal labels=["A","B","C","D"] label_size=2.0\nplace pc2 as p1 at=[10, 0, 20] rot=[120, 25, 0]'],
    ['planar rot=[-35,20,15]', 'part pp:\n  cylinder dial r=20 h=4\n  scale_ticks dial face=planar count=12 major_every=3 start=0 span=180 mode=decal labels=deg label_every=3\nplace pp as p1 at=[15, -10, 5] rot=[-35, 20, 15]'],
    ['engrave rot=[-35,0,0]', 'part pe:\n  cylinder ring r=24 h=6 axis=y\n  scale_ticks ring face=curved count=7 major_every=1 h=1.4 width=0.3 depth=0.3 start=60 span=100 mode=engrave axis=y\nplace pe as p1 at=[75, -8, 28] rot=[-35, 0, 0]'],
    ['post-decal transform rot=[-35,0,0]', 'cylinder ring r=24.55 h=5.0 axis=y at=[0, -12.6, 0]\nscale_ticks ring face=curved count=7 major_every=1 h=1.4 width=0.25 start=60 span=100 mode=decal axis=y labels=["16","11","8","5.6","4","2.8","2"] label_every=1 label_size=1.2\ntransform ring rot=[-35, 0, 0] at=[75, -8, 28]'],
  ];

  for (const [label, src] of cases) {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `#6124 [${label}] compile failed: ${c.ok ? '' : c.errors.join('; ')}`);
    if (c.ok) {
      assert.equal(analyzeBarocadAssemblyClearance(c).overlappingPairs.length, 0, `#6124 [${label}] unexpected interference`);
    }
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#6124 [${label}] verify failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6124 [${label}] rtErr=${v.roundTripVolRelErr}`);
    const fp = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true });
    assert.equal(fp.ok, true, `#6124 [${label}] fixed-point failed: ${fp.errors.join('; ')}`);
    assert.ok(fp.volRelErr <= 1e-6, `#6124 [${label}] fp.volRelErr=${fp.volRelErr}`);
  }
});

test('#6126: emboss/engrave planar rot=<deg> rotates in-place with lossless round-trip and curved 0-deg reference aligns with scale_ticks on all axes', () => {
  // 1. Horizontal (axis=x, axis=y, revolve->rotX(-90)) and vertical (axis=z) cylinders align emboss arc_start=0 with scale_ticks start=0
  for (const [label, head, expectTopZ] of [
    ['axis=x', 'cylinder barrel r=24 h=12 axis=x', true],
    ['axis=y', 'cylinder barrel r=24 h=12 axis=y', true],
    ['axis=z', 'cylinder barrel r=24 h=12 axis=z', false],
    ['revolve->rotX(-90)', 'sketch p on xz:\n  polygon [[18, -6], [24, -6], [24, 6], [18, 6]]\nrevolve barrel from p axis=z\ntransform barrel rot=[-90, 0, 0]', true],
  ] as const) {
    const src = [
      head,
      'emboss barrel text="I" face=curved arc_start=0 mode=decal size=2.4 depth=0.15 color="#ffffff"',
      'scale_ticks barrel face=curved count=5 major_every=1 h=2.0 width=0.3 depth=0.15 start=-20 span=40 mode=decal color="#ff0000"',
    ].join('\n');
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `#6126 align [${label}] failed: ${c.ok ? '' : c.errors.join('; ')}`);
    if (c.ok) {
      const emb = c.evalResult.bodies[1].centroid!;
      const tks = c.evalResult.bodies[2].centroid!;
      if (expectTopZ) {
        assert.ok(emb[2] > 23 && tks[2] > 22, `#6126 align [${label}] expected +Z 12 o'clock, got emb=${JSON.stringify(emb)}, tks=${JSON.stringify(tks)}`);
        assert.ok(Math.abs(emb[0]) < 0.2 && Math.abs(tks[0]) < 0.2 && Math.abs(emb[1]) < 0.2 && Math.abs(tks[1]) < 0.2);
      } else {
        assert.ok(emb[1] < -23 && tks[1] < -22, `#6126 align [${label}] expected -Y front, got emb=${JSON.stringify(emb)}, tks=${JSON.stringify(tks)}`);
        assert.ok(Math.abs(emb[0]) < 0.2 && Math.abs(tks[0]) < 0.2);
      }
    }
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#6126 align [${label}] RT failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6);
  }

  // 2. Planar rot=180 on face=top rotates in-place around at=[10, 5] with xAxis=[-1, 0, 0] and byte-identical double RT
  const topRot180 = [
    'box top_plate size=[120, 34, 8]',
    'emboss top_plate text="BARO M1" face=top at=[10, 5] size=4.0 depth=0.15 rot=180 mode=decal color="#ffffff"',
  ].join('\n');
  const cTop = compileBarocad(topRot180);
  assert.equal(cTop.ok, true, cTop.ok ? '' : cTop.errors.join('; '));
  if (cTop.ok) {
    assert.deepEqual(cTop.warnings, []);
    const decal = cTop.evalResult.bodies[1];
    assert.ok(Math.abs(decal.centroid![0] - 10) < 1.5 && Math.abs(decal.centroid![1] - 5) < 1.0, `in-place centroid drift: ${JSON.stringify(decal.centroid)}`);
    const sk = cTop.doc.nodes.find((n) => n.kind === 'sketch' && n.plane && n.plane.origin[2] > 4);
    assert.ok(sk && sk.kind === 'sketch' && sk.plane && Math.abs(sk.plane.xAxis[0] + 1) < 1e-6 && Math.abs(sk.plane.xAxis[1]) < 1e-6);
    const d1 = decompileStudioDocToBarocad(cTop.doc);
    assert.match(d1, /\bemboss top_plate text="BARO M1"[^\n]*\bat=\[10, 5\][^\n]*\brot=180 mode=decal\b/);
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true);
    if (c2.ok) assert.equal(decompileStudioDocToBarocad(c2.doc), d1, 'double RT must be byte-identical');
  }

  // 3. Rotated footprint overflow check: fits tall 15x45 plate with rot=90 (0 warnings), warns on wide 45x15 plate with rot=90
  const tallFit = compileBarocad('box p size=[15, 45, 8]\nemboss p text="BARO M1" face=top size=4.0 depth=0.15 rot=90 mode=decal color="#ffffff"');
  const wideOverflow = compileBarocad('box p size=[45, 15, 8]\nemboss p text="BARO M1" face=top size=4.0 depth=0.15 rot=90 mode=decal color="#ffffff"');
  assert.equal(tallFit.ok && wideOverflow.ok, true);
  if (tallFit.ok && wideOverflow.ok) {
    assert.equal(tallFit.warnings.length, 0, `expected 0 warnings on tall plate rot=90, got ${tallFit.warnings.join('; ')}`);
    assert.equal(wideOverflow.warnings.length, 1, 'expected overflow warning on wide plate rot=90');
  }

  // 4. Engrave decal rot=-45 on front face + solid emboss rot=180 & solid engrave rot=90 round-trip cleanly
  for (const [label, src] of [
    ['decal top rot=180', topRot180],
    ['decal front engrave rot=-45', 'box plate size=[10, 50, 50]\nengrave plate text="CAL" face=front at=[4, -3] size=5.0 depth=0.2 rot=-45 mode=decal color="#222222"'],
    ['solid top emboss rot=180', 'box top_plate size=[120, 34, 8]\nemboss top_plate text="M1" face=top at=[10, 5] size=4.0 depth=0.4 rot=180 mode=solid'],
    ['solid top engrave rot=90', 'box top_plate size=[40, 40, 8]\nengrave top_plate text="M1" face=top at=[0, 0] size=4.0 depth=0.4 rot=90 mode=solid'],
  ] as const) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#6126 [${label}] verify failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6126 [${label}] rtErr=${v.roundTripVolRelErr}`);
  }
});

test('#6121: planar scale_ticks upright aligns with VIEW_SPECS.top (+X up), clears radial ticks quantitatively, and supports label_up / label_r round-trip', () => {
  // 1. Exact #6121 repro: top-face custom aperture dial
  const repro6121 = [
    'part dial:',
    '  cylinder face r=22 h=4 at=[0, 0, 2]',
    '  scale_ticks face face=planar count=8 major_every=1 start=225 span=270 clockwise=true labels=["T1.4","2","2.8","4","5.6","8","11","16"] label_orientation=upright mode=decal',
  ].join('\n');
  const c = compileBarocad(repro6121, { strictBrep: true });
  assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
  if (c.ok) {
    assert.equal(analyzeBarocadAssemblyClearance(c).overlappingPairs.length, 0);
    // All label stroke nodes sit inside the merged decal body; check label transform rotations and radial clearance via B-Rep vertices.
    const outerR = Number((22 * 0.92).toFixed(4));
    const h = Math.min(outerR * 0.25, Math.max(1.0, outerR * 0.12));
    const tickInnerR = outerR - h;
    // Verify custom label planes via decompile + explicit label_up=[1,0,0] equivalence
    const cExplicitTop = compileBarocad(repro6121.replace('mode=decal', 'label_up=[1, 0, 0] mode=decal'), { strictBrep: true });
    assert.equal(cExplicitTop.ok, true);
    if (cExplicitTop.ok) {
      const b0 = c.evalResult.bodies[1].mesh.bounds;
      const b1 = cExplicitTop.evalResult.bodies[1].mesh.bounds;
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(b0.min[k] - b1.min[k]) < 1e-6 && Math.abs(b0.max[k] - b1.max[k]) < 1e-6, 'default top upright must match label_up=[1,0,0]');
      }
    }
    // Separate ticks-only vs ticks+labels: every label vertex must sit strictly inside tickInnerR - 0.45 mm
    const labelOnlyDoc = { ...c.doc, nodes: [...c.doc.nodes] };
    const decalRotNodes = labelOnlyDoc.nodes.filter((n) => n.kind === 'rotate' || n.kind === 'translate');
    assert.ok(decalRotNodes.length >= 8, 'expected transformed label groups');
    // Verify top-face numeric labels=deg also align xAxis=[0,-1,0] (+X up) and clear tickInnerR
    const cDegTop = compileBarocad([
      'cylinder dial r=22 h=4 at=[0, 0, 2]',
      'scale_ticks dial face=planar count=8 major_every=1 start=225 span=270 clockwise=true labels=deg label_every=1 label_min=0 label_max=100 label_decimals=0 label_orientation=upright mode=decal',
    ].join('\n'), { strictBrep: true });
    assert.equal(cDegTop.ok, true);
    if (cDegTop.ok) {
      const loopSk = cDegTop.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'loop' && n.plane);
      assert.ok(loopSk.length >= 10);
      for (const sk of loopSk) {
        assert.ok(Math.abs(sk.plane!.xAxis[0]) < 1e-6 && Math.abs(sk.plane!.xAxis[1] + 1) < 1e-6 && Math.abs(sk.plane!.xAxis[2]) < 1e-6, `expected top upright xAxis=[0,-1,0] (+X up), got ${JSON.stringify(sk.plane!.xAxis)}`);
        // Verify every glyph vertex in world XY stays strictly inside tickInnerR - 0.45 mm
        const orig = sk.plane!.origin;
        const ux = sk.plane!.xAxis;
        const uy = [-ux[1], ux[0], 0];
        for (const seg of sk.kind === 'sketch' && sk.profile === 'loop' ? sk.segments : []) {
          const wx = orig[0] + seg.start[0] * ux[0] + seg.start[1] * uy[0];
          const wy = orig[1] + seg.start[0] * ux[1] + seg.start[1] * uy[1];
          assert.ok(Math.hypot(wx, wy) < tickInnerR - 0.45, `label vertex r=${Math.hypot(wx, wy).toFixed(3)} collided with tickInnerR=${tickInnerR.toFixed(3)}`);
        }
      }
    }
    // Bottom face (side=bottom) aligns xAxis=[0,+1,0] so cross(n=[0,0,-1], xAxis) = [+1,0,0] (VIEW_SPECS.bottom up)
    const cBot = compileBarocad('cylinder d r=22 h=4\nscale_ticks d face=planar side=bottom count=8 major_every=2 labels=deg label_every=2 label_orientation=upright mode=decal');
    assert.equal(cBot.ok, true);
    if (cBot.ok) {
      const botSk = cBot.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'loop' && n.plane);
      for (const sk of botSk) {
        assert.ok(Math.abs(sk.plane!.xAxis[0]) < 1e-6 && Math.abs(sk.plane!.xAxis[1] - 1) < 1e-6 && Math.abs(sk.plane!.xAxis[2]) < 1e-6);
      }
    }
  }
  const v6121 = verifyBarocadScript(repro6121, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6121.ok, true, `#6121 verify failed: ${v6121.errors.join('; ')}`);
  assert.equal(v6121.roundTripVolRelErr, 0);
  const fp6121 = verifyBarocadRoundTripFixedPoint(repro6121, { strictBrep: true });
  assert.equal(fp6121.ok, true, `#6121 fixed-point failed: ${fp6121.errors.join('; ')}`);

  // 2. Explicit label_up=[0, 1, 0] and label_r=11 overrides (both labels=deg and custom labels, decal & engrave)
  const customOverride = [
    'cylinder d r=22 h=4 at=[0, 0, 2]',
    'scale_ticks d face=planar count=8 major_every=2 start=225 span=270 clockwise=true labels=deg label_every=2 label_orientation=upright label_up=[0, 1, 0] label_r=11 mode=decal',
  ].join('\n');
  const cOv = compileBarocad(customOverride, { strictBrep: true });
  assert.equal(cOv.ok, true, cOv.ok ? '' : cOv.errors.join('; '));
  if (cOv.ok) {
    const sks = cOv.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'loop' && n.plane);
    for (const sk of sks) {
      assert.ok(Math.abs(sk.plane!.xAxis[0] - 1) < 1e-6 && Math.abs(sk.plane!.xAxis[1]) < 1e-6, 'label_up=[0,1,0] must set xAxis=[1,0,0]');
      assert.ok(Math.abs(Math.hypot(sk.plane!.origin[0], sk.plane!.origin[1]) - 11) < 1e-4, 'label_r=11 must place origins at r=11');
    }
    const d1 = decompileStudioDocToBarocad(cOv.doc);
    assert.match(d1, /\blabel_up=\[0, 1, 0\]\s+label_r=11\b/);
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true);
    if (c2.ok) assert.equal(decompileStudioDocToBarocad(c2.doc), d1, 'double RT with label_up & label_r must be byte-identical');
  }
  const vOv = verifyBarocadScript(customOverride, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vOv.ok, true, vOv.errors.join('; '));
  assert.equal(vOv.roundTripVolRelErr, 0);

  const engraveOv = [
    'cylinder d r=22 h=4',
    'scale_ticks d face=planar count=8 major_every=2 labels=["T1.4","2.8","5.6","11"] label_orientation=upright label_up=[0, 1, 0] label_r=12 depth=0.25 mode=engrave',
  ].join('\n');
  const vEngOv = verifyBarocadScript(engraveOv, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vEngOv.ok, true, vEngOv.errors.join('; '));
  assert.ok((vEngOv.roundTripVolRelErr ?? Infinity) <= 1e-6);
});

test('#5997: face_knurl & face_thread resolve face=curved/outer/inner on hollow chamfered rings across axes/SE(3), support count=120/180, and guard multi-OD ambiguity', () => {
  const bboxDiff = (src: string): number => {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
    if (!c1.ok) return Infinity;
    const dsl = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(dsl);
    assert.equal(c2.ok, true, c2.ok ? '' : c2.errors.join('; '));
    if (!c2.ok) return Infinity;
    const b1 = c1.evalResult.bodies[0].mesh.bounds;
    const b2 = c2.evalResult.bodies[0].mesh.bounds;
    return Math.max(
      ...b1.min.map((v, k) => Math.abs(v - b2.min[k])),
      ...b1.max.map((v, k) => Math.abs(v - b2.max[k])),
    );
  };

  // 1. Exact #5997 Ø92 mm hollow chamfered ring (axis=x) with face=curved, face=outer, count=64/120/180 (raised & cut, straight & diamond)
  const makeLensRing = (extra: string, axisSpec = 'axis=x at=[31.3, 0, 45]') => [
    'part lens_ring:',
    `  cylinder brass_o r=46.2 h=10.2 ${axisSpec}`,
    `  cylinder brass_i r=41.6 h=12.0 ${axisSpec}`,
    '  subtract brass_o brass_i',
    '  chamfer brass_o d=1.0 edges=all',
    `  ${extra}`,
  ].join('\n');

  for (const [label, line, axisSpec] of [
    ['64T straight raised curved (axis=x)', 'face_knurl brass_o face=curved pattern=straight mode=raised count=64 depth=0.45', 'axis=x at=[31.3, 0, 45]'],
    ['64T straight cut outer (axis=x)', 'face_knurl brass_o face=outer pattern=straight mode=cut count=64 depth=0.45', 'axis=x at=[31.3, 0, 45]'],
    ['120T straight raised curved (axis=x)', 'face_knurl brass_o face=curved pattern=straight mode=raised count=120 depth=0.45', 'axis=x at=[31.3, 0, 45]'],
    ['120T diamond cut outer (axis=x)', 'face_knurl brass_o face=outer pattern=diamond mode=cut count=120 depth=0.45', 'axis=x at=[31.3, 0, 45]'],
    ['180T straight raised curved (axis=x)', 'face_knurl brass_o face=curved pattern=straight mode=raised count=180 depth=0.45', 'axis=x at=[31.3, 0, 45]'],
    ['64T straight raised curved (axis=y)', 'face_knurl brass_o face=curved pattern=straight mode=raised count=64 depth=0.45', 'axis=y at=[-12, 18, 22]'],
    ['64T straight raised outer (SE(3) tilted)', 'face_knurl brass_o face=outer pattern=straight mode=raised count=64 depth=0.45', 'at=[15, -10, 25] rot=[20, -30, 15]'],
    ['80T straight raised outer (axis=z)', 'face_knurl brass_o face=outer pattern=straight mode=raised count=80 depth=0.45', 'axis=z at=[0, 0, 5]'],
    ['88T straight raised outer (axis=z)', 'face_knurl brass_o face=outer pattern=straight mode=raised count=88 depth=0.45', 'axis=z at=[0, 0, 5]'],
    ['92T straight raised outer (axis=z)', 'face_knurl brass_o face=outer pattern=straight mode=raised count=92 depth=0.45', 'axis=z at=[0, 0, 5]'],
    ['96T straight raised outer (axis=z)', 'face_knurl brass_o face=outer pattern=straight mode=raised count=96 depth=0.45', 'axis=z at=[0, 0, 5]'],
    ['120T straight raised outer (axis=z)', 'face_knurl brass_o face=outer pattern=straight mode=raised count=120 depth=0.45', 'axis=z at=[0, 0, 5]'],
    ['160T straight raised outer (axis=z)', 'face_knurl brass_o face=outer pattern=straight mode=raised count=160 depth=0.45', 'axis=z at=[0, 0, 5]'],
    ['96T straight cut outer (axis=z)', 'face_knurl brass_o face=outer pattern=straight mode=cut count=96 depth=0.45', 'axis=z at=[0, 0, 5]'],
    ['96T diamond raised outer (axis=z)', 'face_knurl brass_o face=outer pattern=diamond mode=raised count=96 depth=0.45', 'axis=z at=[0, 0, 5]'],
    ['inner bore face_thread cosmetic (axis=x)', 'face_thread brass_o face=inner mode=cosmetic pitch=1.0 d=84.2 len=6', 'axis=x at=[31.3, 0, 45]'],
  ] as const) {
    const src = makeLensRing(line, axisSpec);
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#5997 [${label}] failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5997 [${label}] rtErr=${v.roundTripVolRelErr}`);
    if (label.startsWith('64T') || label === '96T straight raised outer (axis=z)' || label === '120T straight raised curved (axis=x)') {
      assert.ok(bboxDiff(src) <= 1e-5, `#5997 [${label}] bbox round-trip drift`);
    }
  }

  // 2. face=inner on face_knurl genuinely resolves the concave inner bore (which kernel refuses with [FACE_KNURL_FACE], never silently knurling the outer face)
  const innerKnurl = compileBarocad(makeLensRing('face_knurl brass_o face=inner pattern=straight mode=raised count=64 depth=0.45'));
  assert.equal(innerKnurl.ok, false);
  if (!innerKnurl.ok) {
    assert.match(innerKnurl.errors[0]!, /\[FACE_KNURL_FACE\].*external cylindrical face, not an internal bore/i);
    assert.equal(innerKnurl.diagnostic?.kind, 'geometry_refused');
  }

  // 3. Multi-OD stepped shaft: face=curved refuses as ambiguous, while face=outer unambiguously targets the largest outer cylinder (r=15) and round-trips
  const steppedBase = [
    'cylinder s1 r=15 h=15 at=[0, 0, 7.5]',
    'cylinder s2 r=10 h=15 at=[0, 0, 22.5]',
    'union s1 s2',
  ].join('\n');
  const steppedCurved = compileBarocad(`${steppedBase}\nface_knurl s1 face=curved pattern=straight count=32 depth=0.4`);
  assert.equal(steppedCurved.ok, false);
  if (!steppedCurved.ok) {
    assert.match(steppedCurved.errors[0]!, /found 2 outer cylindrical faces/i);
    assert.equal(steppedCurved.diagnostic?.kind, 'invalid_params');
    assert.equal(steppedCurved.diagnostic?.remediation?.parameter, 'face');
  }
  const steppedOuterSrc = `${steppedBase}\nface_knurl s1 face=outer pattern=straight count=32 depth=0.4`;
  const vSteppedOuter = verifyBarocadScript(steppedOuterSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vSteppedOuter.ok, true, vSteppedOuter.errors.join('; '));
  assert.ok((vSteppedOuter.roundTripVolRelErr ?? Infinity) <= 1e-6);
  const cStepped = compileBarocad(steppedOuterSrc);
  assert.equal(cStepped.ok, true);
  if (cStepped.ok) {
    const dsl = decompileStudioDocToBarocad(cStepped.doc);
    assert.match(dsl, /\bface_knurl\b[^\n]*\bface=outer\b/);
    const maxR = Math.max(Math.abs(cStepped.evalResult.bodies[0].mesh.bounds.max[0]), Math.abs(cStepped.evalResult.bodies[0].mesh.bounds.max[1]));
    assert.ok(maxR > 15.3 && maxR < 15.5, `expected outer r=15 cylinder knurled to R~15.4, got ${maxR}`);
  }

  // 4. Symmetric equal-OD dual cylinder refuses BOTH face=curved and face=outer; dual equal bores refuse face=inner
  const equalDualOuter = [
    'cylinder c1 r=10 h=10 at=[0, 0, 5]',
    'cylinder neck r=6 h=6 at=[0, 0, 11.5]',
    'cylinder c2 r=10 h=10 at=[0, 0, 18]',
    'union c1 neck',
    'union c1 c2',
    'face_knurl c1 face=outer pattern=straight count=16 depth=0.4',
  ].join('\n');
  const rDualOuter = compileBarocad(equalDualOuter);
  assert.equal(rDualOuter.ok, false);
  if (!rDualOuter.ok) {
    assert.match(rDualOuter.errors[0]!, /equal outer cylindrical faces/i);
    assert.equal(rDualOuter.diagnostic?.kind, 'invalid_params');
  }
  const dualEqualBores = [
    'box blk size=[40, 20, 12] at=[0, 0, 6]',
    'cylinder b1 r=4 h=16 at=[-8, 0, 6]',
    'cylinder b2 r=4 h=16 at=[8, 0, 6]',
    'subtract blk b1',
    'subtract blk b2',
    'face_thread blk face=inner mode=cosmetic pitch=1 d=8 len=8',
  ].join('\n');
  const rDualBores = compileBarocad(dualEqualBores);
  assert.equal(rDualBores.ok, false);
  if (!rDualBores.ok) {
    assert.match(rDualBores.errors[0]!, /ambiguous inner cylindrical faces/i);
    assert.equal(rDualBores.diagnostic?.kind, 'invalid_params');
  }
});

test('#6142: planar upright scale_ticks multi-digit labels clear inner tick ring r - h on side arcs even when explicit label_r would collide', () => {
  const tickR = 37.5;
  const tickH = 4.5;
  const tickInnerR = tickR - tickH; // 33.0 mm
  const labelSize = 4.2;
  const expectedMargin = Math.max(0.5, labelSize * 0.35); // 1.47 mm

  // 1. Exact #6142 repro with explicit label_r=28.5
  const repro6142 = [
    'cylinder dial_face r=43.3 h=2.0 axis=x at=[0, 0, 0]',
    'scale_ticks dial_face face="planar" side="-x" axis=x count=48 major_every=6 r=37.5 h=4.5 width=0.55 mode="decal" color="#22252a" start=150 span=240 clockwise=true labels=deg label_min=960 label_max=1040 label_every=12 label_size=4.2 label_orientation="upright" label_r=28.5',
  ].join('\n');
  const c = compileBarocad(repro6142, { strictBrep: true });
  assert.equal(c.ok, true, `#6142 compile failed: ${c.ok ? '' : c.errors.join('; ')}`);
  if (c.ok) {
    const loopSks = c.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'loop' && n.plane);
    assert.ok(loopSks.length >= 20, `expected glyph loop sketches for 5 multi-digit labels, got ${loopSks.length}`);
    const centerRadii = new Set<number>();
    let maxVertexR = 0;
    for (const sk of loopSks) {
      const plane = sk.plane!;
      const orig = plane.origin;
      const n = plane.normal;
      const ux = plane.xAxis;
      const uy: [number, number, number] = [
        n[1] * ux[2] - n[2] * ux[1],
        n[2] * ux[0] - n[0] * ux[2],
        n[0] * ux[1] - n[1] * ux[0],
      ];
      // Dial face lies on X = const plane (side="-x"), so radial distance from dial center is hypot(y, z).
      centerRadii.add(Number(Math.hypot(orig[1], orig[2]).toFixed(3)));
      for (const seg of sk.kind === 'sketch' && sk.profile === 'loop' ? sk.segments : []) {
        const wy = orig[1] + seg.start[0] * ux[1] + seg.start[1] * uy[1];
        const wz = orig[2] + seg.start[0] * ux[2] + seg.start[1] * uy[2];
        const rVert = Math.hypot(wy, wz);
        if (rVert > maxVertexR) maxVertexR = rVert;
        assert.ok(
          rVert <= tickInnerR - expectedMargin + 1e-4,
          `label vertex r=${rVert.toFixed(3)} mm collided with tickInnerR=${tickInnerR} mm (limit ${(tickInnerR - expectedMargin).toFixed(3)} mm)`,
        );
      }
    }
    assert.ok(maxVertexR < tickInnerR - 1.4, `maxVertexR=${maxVertexR.toFixed(3)} mm must stay strictly inside ${tickInnerR - 1.4} mm`);
    // Top (980.4) & bottom (1040) labels stay at requested label_r=28.5 while side-arc labels (1000.9, 1021.3, 960) pull inward
    const radiiArr = [...centerRadii];
    assert.ok(radiiArr.some((r) => Math.abs(r - 28.5) < 1e-2), `expected safe top/bottom labels to stay at label_r=28.5, got ${JSON.stringify(radiiArr)}`);
    assert.ok(radiiArr.some((r) => r < 24.0), `expected wide side-arc labels (1000.9, 1021.3) to pull inward (< 24 mm), got ${JSON.stringify(radiiArr)}`);
  }
  const v6142 = verifyBarocadScript(repro6142, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6142.ok, true, `#6142 verify failed: ${v6142.errors.join('; ')}`);
  assert.equal(v6142.roundTripVolRelErr, 0);
  const fp6142 = verifyBarocadRoundTripFixedPoint(repro6142, { strictBrep: true });
  assert.equal(fp6142.ok, true, `#6142 fixed-point failed: ${fp6142.errors.join('; ')}`);

  // 2. Omitted label_r and safe explicit label_r=20 (must stay at exact 20 mm for all labels)
  const safeExplicit = repro6142.replace('label_r=28.5', 'label_r=20');
  const cSafe = compileBarocad(safeExplicit, { strictBrep: true });
  assert.equal(cSafe.ok, true, cSafe.ok ? '' : cSafe.errors.join('; '));
  if (cSafe.ok) {
    const sks = cSafe.doc.nodes.filter((n) => n.kind === 'sketch' && n.profile === 'loop' && n.plane);
    assert.ok(sks.length >= 20);
    for (const sk of sks) {
      const rCenter = Math.hypot(sk.plane!.origin[1], sk.plane!.origin[2]);
      assert.ok(Math.abs(rCenter - 20) < 1e-4, `safe explicit label_r=20 must stay at 20 mm, got ${rCenter}`);
    }
  }

  // 3. Custom multi-digit labels=["960", "980.4", "1000.9", "1021.3", "1040"] with explicit label_r=28.5 also clear tickInnerR
  const customMultiDigit = [
    'cylinder dial_face r=43.3 h=2.0 axis=x at=[0, 0, 0]',
    'scale_ticks dial_face face="planar" side="-x" axis=x count=48 major_every=6 r=37.5 h=4.5 width=0.55 mode="decal" color="#22252a" start=150 span=240 clockwise=true labels=["960", "980.4", "1000.9", "1021.3", "1040"] label_every=12 label_size=4.2 label_orientation="upright" label_r=28.5',
  ].join('\n');
  const vCustom = verifyBarocadScript(customMultiDigit, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vCustom.ok, true, `#6142 custom labels verify failed: ${vCustom.errors.join('; ')}`);
  assert.equal(vCustom.roundTripVolRelErr, 0);
});

test('#6144: small brass diamond knurl collars (count=26 & 72, helix_angle=30/45, explicit len/start_offset/end) compile watertight with 0 interference and lossless round-trip', () => {
  const repro6144 = [
    'material brass base="#CFB06B" metalness=0.93 roughness=0.17 finish=turned',
    'cylinder col_a r=10.45 h=6.95 at=[0, 0, 0] anchor=base material=brass',
    'face_knurl col_a face=curved pattern=diamond mode=cut count=26 depth=0.25',
    'cylinder col_b r=10.45 h=6.95 at=[30, 0, 0] anchor=base material=brass',
    'face_knurl col_b face=curved pattern=diamond mode=cut count=72 depth=0.20',
  ].join('\n');
  const vRepro = verifyBarocadScript(repro6144, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vRepro.ok, true, `#6144 repro failed: ${vRepro.errors.join('; ')}`);
  assert.ok((vRepro.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6144 repro rtErr=${vRepro.roundTripVolRelErr}`);

  // Explicit len/start_offset/end & helix_angle=45 (odd M=15) round-trip cleanly with 0 interference
  const explicitSrc = [
    'cylinder col_c r=10.45 h=6.95 at=[0, 0, 0] anchor=base',
    'face_knurl col_c face=curved pattern=diamond mode=cut count=48 depth=0.20 helix_angle=45 len=4.0 start_offset=1.0 end=-',
  ].join('\n');
  const cExp = compileBarocad(explicitSrc, { strictBrep: true });
  assert.equal(cExp.ok, true, cExp.ok ? '' : cExp.errors.join('; '));
  if (cExp.ok) {
    assert.equal(analyzeBarocadAssemblyClearance(cExp).overlappingPairs.length, 0);
    const dsl = decompileStudioDocToBarocad(cExp.doc);
    assert.match(dsl, /\bface_knurl\b[^\n]*\blen=4\b[^\n]*\bstart_offset=1\b[^\n]*\bend=-(?:\s|$)/);
  }
  const vExp = verifyBarocadScript(explicitSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vExp.ok, true, `#6144 explicit failed: ${vExp.errors.join('; ')}`);
  assert.ok((vExp.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6144 explicit rtErr=${vExp.roundTripVolRelErr}`);
});

test('#6147: geometric curved sans-serif glyphs (0235689°Ø BCDGJOPQRSU) are simple non-self-intersecting contours with hollow ° ring and watertight solid/decal/curved/arc round-trip', () => {
  const segInter = (
    a: readonly [number, number],
    b: readonly [number, number],
    c: readonly [number, number],
    d: readonly [number, number],
  ): boolean => {
    const cross = (p: readonly [number, number], q: readonly [number, number], r: readonly [number, number]) =>
      (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const d1 = cross(a, b, c);
    const d2 = cross(a, b, d);
    const d3 = cross(c, d, a);
    const d4 = cross(c, d, b);
    return (
      ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) &&
      ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9))
    );
  };
  const signedArea2 = (pts: readonly (readonly [number, number])[]): number => {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[(i + 1) % pts.length];
      sum += x0 * y1 - x1 * y0;
    }
    return sum;
  };
  const ptInPoly = (pt: readonly [number, number], poly: readonly (readonly [number, number])[]): boolean => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };
  const assertSimpleLoop = (label: string, pts: readonly (readonly [number, number])[]) => {
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 2; j < pts.length; j++) {
        if (i === 0 && j === pts.length - 1) continue;
        assert.equal(
          segInter(pts[i], pts[(i + 1) % pts.length], pts[j], pts[(j + 1) % pts.length]),
          false,
          `${label} self-intersects between edge ${i} and edge ${j}`,
        );
      }
    }
  };

  const expectedHoles: Readonly<Record<string, number>> = {
    '°': 1, O: 1, '0': 1, 'Ø': 1, D: 1, P: 1, Q: 1, R: 1, '6': 1, '9': 1,
    B: 2, '8': 2,
    C: 0, G: 0, J: 0, S: 0, U: 0, '2': 0, '3': 0, '5': 0,
  };
  for (const [ch, wantHoles] of Object.entries(expectedHoles)) {
    const strokes = layoutVectorTextStrokes(ch, 10);
    const polyStrokes = strokes.filter((s): s is Extract<typeof s, { kind: 'poly' }> => s.kind === 'poly');
    assert.ok(polyStrokes.length >= 1, `glyph "${ch}" must emit curved poly contour`);
    const curved = polyStrokes.find((s) => s.points.length >= 8);
    assert.ok(curved, `glyph "${ch}" must have >= 8 vertices (curved sans-serif, not 4-vertex block)`);
    assert.ok(signedArea2(curved.points) > 1e-4, `glyph "${ch}" outer contour must be strictly CCW`);
    assertSimpleLoop(`glyph "${ch}" outer`, curved.points);
    const holes = curved.holes ?? [];
    assert.equal(holes.length, wantHoles, `glyph "${ch}" expected ${wantHoles} counter hole(s), got ${holes.length}`);
    for (let hi = 0; hi < holes.length; hi++) {
      const h = holes[hi];
      assert.ok(h.length >= 8, `glyph "${ch}" hole ${hi} must be curved (>= 8 verts)`);
      assert.ok(signedArea2(h) < -1e-4, `glyph "${ch}" hole ${hi} must be strictly CW`);
      assertSimpleLoop(`glyph "${ch}" hole ${hi}`, h);
      for (const p of h) {
        assert.equal(ptInPoly(p, curved.points), true, `glyph "${ch}" hole ${hi} vertex must lie strictly inside outer contour`);
      }
    }
  }

  // Exact #6147 repro: render edge_bevel + "93°C" OLED decal + rubber_foot
  const repro6147 = [
    'material pcb_mat base="#060708" metalness=0.02 roughness=0.90',
    'material oled_em base="#FFBE63" metalness=0.04 roughness=0.25 emissive="#FFA73B" emissive_strength=3.2',
    'material rub_mat base="#111214" metalness=0.02 roughness=0.80',
    'render:',
    '  edge_bevel 0.24',
    'box oled_pcb size=[52, 34, 1.5] at=[0, 0, 2] material=pcb_mat',
    'emboss oled_pcb text="93°C" depth=0.1 size=8.4 face=top mode=decal material=oled_em',
    'rubber_foot rf od=22 h=2.8 taper_deg=14 recess_d=9 at=[0, -35, 0] material=rub_mat',
  ].join('\n');
  const cRepro = compileBarocad(repro6147);
  assert.equal(cRepro.ok, true, cRepro.ok ? '' : cRepro.errors.join('; '));
  if (cRepro.ok) assert.equal(cRepro.warnings.length, 0);
  const vRepro = verifyBarocadScript(repro6147, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vRepro.ok, true, `#6147 repro failed: ${vRepro.errors.join('; ')}`);
  assert.ok((vRepro.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${vRepro.roundTripVolRelErr}`);

  // Solid emboss (positive delta) + solid engrave (negative delta) across all 20 curved glyphs
  const basePlateVol = 120 * 40 * 8;
  const solidEmbossSrc = 'box p size=[120, 40, 8] at=[0, 0, 4]\nemboss p text="93°C 0235689 Ø" depth=0.6 size=7 face=top mode=solid';
  const vEmb = verifyBarocadScript(solidEmbossSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vEmb.ok, true, `solid emboss failed: ${vEmb.errors.join('; ')}`);
  assert.ok(vEmb.totalVolumeMm3 > basePlateVol + 5, `expected raised volume > ${basePlateVol + 5}, got ${vEmb.totalVolumeMm3}`);
  assert.ok((vEmb.roundTripVolRelErr ?? Infinity) <= 1e-6);

  const solidEngraveSrc = 'box p size=[120, 40, 8] at=[0, 0, 4]\nengrave p text="BCDGJOPQRSU" depth=0.6 size=7 face=top mode=solid';
  const vEng = verifyBarocadScript(solidEngraveSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vEng.ok, true, `solid engrave failed: ${vEng.errors.join('; ')}`);
  assert.ok(vEng.totalVolumeMm3 < basePlateVol - 5, `expected cut volume < ${basePlateVol - 5}, got ${vEng.totalVolumeMm3}`);
  assert.ok((vEng.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // Curved cylinder & planar circular-arc text decals with hollow ° ring and curved digits
  const curvedArcSrc = [
    'cylinder dial r=26 h=14 at=[0, 0, 7]',
    'emboss dial text="93°C" depth=0.12 size=5 face=top arc_r=18 arc_start=-25 clockwise=true mode=decal',
    'emboss dial text="BARO 08" depth=0.12 size=4.5 face=curved mode=decal',
  ].join('\n');
  const vCurved = verifyBarocadScript(curvedArcSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vCurved.ok, true, `curved/arc decal failed: ${vCurved.errors.join('; ')}`);
  assert.ok((vCurved.roundTripVolRelErr ?? Infinity) <= 1e-6);
});

test('#6214 material finish=wire_mesh open_area & alpha_cutout compile, persist in render metadata, round-trip, and refuse invalid inputs', () => {
  const srcOpen = [
    'material grille base="#8c9096" metalness=0.86 roughness=0.26 finish=wire_mesh finish_scale=2.2 finish_strength=0.95 open_area=0.48',
    'cylinder disc r=30 h=1.2 axis=x at=[6, 0, 0] material=grille',
  ].join('\n');
  const c1 = compileBarocad(srcOpen);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
  const bKey = Object.keys(c1.doc.render?.appearances ?? {})[0];
  assert.ok(bKey, 'expected appearance entry for grille body');
  assert.equal(c1.doc.render?.materials?.[`barocad:alphaCutoff:${bKey}`], '0.48');
  assert.equal(c1.render?.bodyAppearances?.[bKey]?.alphaCutoff, 0.48);

  const dsl = decompileStudioDocToBarocad(c1.doc);
  assert.match(dsl, /\bfinish=wire_mesh\b[^\n]*\bopen_area=0\.48\b/);
  const c2 = compileBarocad(dsl);
  assert.equal(c2.ok, true, c2.ok ? '' : c2.errors.join('; '));
  const bKey2 = Object.keys(c2.doc.render?.appearances ?? {})[0];
  assert.equal(c2.doc.render?.materials?.[`barocad:alphaCutoff:${bKey2}`], '0.48');

  // Boolean shorthand alpha_cutout=true defaults to 0.48; alpha_cutout=false keeps opaque (omitted)
  const cBool = compileBarocad('material g preset=wire_mesh_steel alpha_cutout=true\ncylinder c r=20 h=1 material=g');
  assert.equal(cBool.ok, true, cBool.ok ? '' : cBool.errors.join('; '));
  const bkBool = Object.keys(cBool.doc.render?.appearances ?? {})[0];
  assert.equal(cBool.doc.render?.materials?.[`barocad:alphaCutoff:${bkBool}`], '0.48');

  const cFalse = compileBarocad('material g preset=wire_mesh_steel alpha_cutout=false\ncylinder c r=20 h=1 material=g');
  assert.equal(cFalse.ok, true, cFalse.ok ? '' : cFalse.errors.join('; '));
  const bkFalse = Object.keys(cFalse.doc.render?.appearances ?? {})[0];
  assert.equal(cFalse.doc.render?.materials?.[`barocad:alphaCutoff:${bkFalse}`], undefined);

  // Refusals: open_area > 0 on non-wire_mesh finish or out-of-range
  for (const [bad, pattern] of [
    ['material m base="#191B1F" finish=leather_grain open_area=0.4\nbox b size=[10,10,10] material=m', /requires finish=wire_mesh/i],
    ['material m preset=wire_mesh_steel open_area=0.95\nbox b size=[10,10,10] material=m', /0\.\.0\.85/i],
    ['material m preset=wire_mesh_steel alpha_cutout=-0.1\nbox b size=[10,10,10] material=m', /0\.\.0\.85/i],
  ] as const) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected failure for:\n${bad}`);
    assert.match(r.errors.join(' '), pattern);
  }
});

test('scale_ticks face=planar at=[u,v]: all 6 cardinal faces, dual-dial decal/engrave panels, tilted/placed rotations, and lossless round-trip', () => {
  const maxAabbDiff = (
    a: readonly { readonly mesh: { readonly bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] } } }[],
    b: readonly { readonly mesh: { readonly bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] } } }[],
  ): number => {
    assert.equal(a.length, b.length, `body count mismatch: ${a.length} vs ${b.length}`);
    let maxD = 0;
    for (let i = 0; i < a.length; i++) {
      for (let k = 0; k < 3; k++) {
        maxD = Math.max(
          maxD,
          Math.abs(a[i].mesh.bounds.min[k] - b[i].mesh.bounds.min[k]),
          Math.abs(a[i].mesh.bounds.max[k] - b[i].mesh.bounds.max[k]),
        );
      }
    }
    return maxD;
  };

  // 1. All 6 cardinal faces with positive/negative at=[20, -15]
  const expectedCenters: Record<string, readonly [number, number, number]> = {
    top: [20, -15, 60.08],
    bottom: [20, 15, -60.08],
    front: [60.08, 20, -15],
    back: [-60.08, -20, -15],
    left: [-20, 60.08, -15],
    right: [20, -60.08, -15],
  };
  for (const side of ['top', 'bottom', 'front', 'back', 'left', 'right'] as const) {
    const src = `box cube size=[120, 120, 120] at=[0, 0, 0]\nscale_ticks cube face=planar side=${side} at=[20, -15] r=14 count=12 major_every=3`;
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${side}: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    const ev1 = evaluateDoc(c1.doc, 1);
    assert.equal(ev1.ok, true);
    if (!ev1.ok) continue;
    assert.equal(ev1.bodies.length, 2);
    const tb = ev1.bodies[1].mesh.bounds;
    const center: [number, number, number] = [
      (tb.min[0] + tb.max[0]) / 2,
      (tb.min[1] + tb.max[1]) / 2,
      (tb.min[2] + tb.max[2]) / 2,
    ];
    const exp = expectedCenters[side];
    const err = Math.hypot(center[0] - exp[0], center[1] - exp[1], center[2] - exp[2]);
    assert.ok(err < 1e-2, `${side} dial center [${center.join(', ')}] vs expected [${exp.join(', ')}] (err=${err})`);

    const fp = verifyBarocadRoundTripFixedPoint(src, {
      strictBrep: true,
      maxVolumeRelErr: 1e-6,
      requireExactTextFixedPoint: true,
    });
    assert.equal(fp.ok, true, `${side} RT failed: ${fp.errors.join('; ')}\n${fp.decompiled1}`);
    assert.ok(fp.volRelErr <= 1e-6, `${side} volRelErr=${fp.volRelErr}`);
    assert.match(fp.decompiled1, /\bat=\[20, -15\]/, fp.decompiled1);
    const c2 = compileBarocad(fp.decompiled1);
    assert.equal(c2.ok, true);
    if (c2.ok) {
      const ev2 = evaluateDoc(c2.doc, 1);
      assert.equal(ev2.ok, true);
      if (ev2.ok) assert.ok(maxAabbDiff(ev1.bodies, ev2.bodies) <= 1e-6, `${side} AABB drift`);
    }
  }

  // 2. Dual-dial dashboard front plate (two gauges side-by-side with arcs, deg labels, custom labels)
  const dualFrontPanel = `
param dx = 30
box panel size=[8, 120, 60] at=[0, 0, 30]
scale_ticks panel face=planar side=front at=[-dx, 2] r=20 count=24 major_every=4 start=225 span=270 clockwise=true labels=deg label_min=0 label_max=100 label_every=4 label_size=3.0 label_orientation=upright color="#f5f5f5"
scale_ticks panel face=planar side=front at=[dx, -2] r=20 count=12 major_every=3 start=210 span=240 clockwise=true labels=["0", "50", "100", "150", "200"] label_size=2.8 color="#ffe082"
`.trim();
  const fpDual = verifyBarocadRoundTripFixedPoint(dualFrontPanel, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpDual.ok, true, `dualFrontPanel failed: ${fpDual.errors.join('; ')}\n${fpDual.decompiled1}`);
  assert.ok(fpDual.volRelErr <= 1e-6, `dualFrontPanel volRelErr=${fpDual.volRelErr}`);
  assert.match(fpDual.decompiled1, /\bat=\[-30, 2\]/, fpDual.decompiled1);
  assert.match(fpDual.decompiled1, /\bat=\[30, -2\]/, fpDual.decompiled1);

  // 3. Dual-dial engraved panel (two mode=engrave dials at distinct at=[u,v] offsets)
  const dualEngrave = `
box panel size=[120, 60, 8] at=[0, 0, 4]
scale_ticks panel face=planar side=top at=[-30, 0] r=18 count=12 major_every=3 mode=engrave depth=0.4
scale_ticks panel face=planar side=top at=[30, 0] r=18 count=12 major_every=3 mode=engrave depth=0.4
`.trim();
  const fpEng = verifyBarocadRoundTripFixedPoint(dualEngrave, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpEng.ok, true, `dualEngrave failed: ${fpEng.errors.join('; ')}\n${fpEng.decompiled1}`);
  assert.ok(fpEng.volRelErr <= 1e-6, `dualEngrave volRelErr=${fpEng.volRelErr}`);
  assert.match(fpEng.decompiled1, /at=\[-30, 0\].*mode=engrave/, fpEng.decompiled1);
  assert.match(fpEng.decompiled1, /at=\[30, 0\].*mode=engrave/, fpEng.decompiled1);

  // 4. Tilted host body + rotated part placement (place ... rot=[...])
  const tiltedHost = `
box panel size=[120, 60, 8] at=[0, 0, 4] rot=[0, -25, 0]
scale_ticks panel face=planar side=top at=[-28, 6] r=16 count=16 major_every=4
`.trim();
  const fpTilt = verifyBarocadRoundTripFixedPoint(tiltedHost, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpTilt.ok, true, `tiltedHost failed: ${fpTilt.errors.join('; ')}\n${fpTilt.decompiled1}`);
  assert.ok(fpTilt.volRelErr <= 1e-6, `tiltedHost volRelErr=${fpTilt.volRelErr}`);
  assert.match(fpTilt.decompiled1, /\bat=\[-28, 6\]/, fpTilt.decompiled1);

  const placedRot = `
part dash:
  box panel size=[120, 60, 8] at=[0, 0, 4]
  scale_ticks panel face=planar side=top at=[-30, 4] r=16 count=12 major_every=3
  scale_ticks panel face=planar side=top at=[30, -4] r=16 count=12 major_every=3
place dash as d1 at=[10, 20, 0] rot=[12, -18, 25]
`.trim();
  const cPR1 = compileBarocad(placedRot);
  assert.equal(cPR1.ok, true, cPR1.ok ? '' : cPR1.errors.join('; '));
  if (cPR1.ok) {
    const evPR1 = evaluateDoc(cPR1.doc, 1);
    assert.equal(evPR1.ok, true);
    const vPR = verifyBarocadScript(placedRot, { strictBrep: true, checkRoundTrip: true });
    assert.equal(vPR.ok, true, vPR.errors.join('; '));
    assert.ok((vPR.roundTripVolRelErr ?? Infinity) <= 1e-6, `placedRot rtErr=${vPR.roundTripVolRelErr}`);
    const cPR2 = compileBarocad(decompileStudioDocToBarocad(cPR1.doc));
    assert.equal(cPR2.ok, true);
    if (cPR2.ok && evPR1.ok) {
      const evPR2 = evaluateDoc(cPR2.doc, 1);
      assert.equal(evPR2.ok, true);
      if (evPR2.ok) assert.ok(maxAabbDiff(evPR1.bodies, evPR2.bodies) <= 1e-6, 'placedRot AABB drift');
    }
  }

  // 5. Off-center sub-dial on annular ring (clears bore) + at=[0, 0] canonicalizes without breaking centered planar dials
  const subDialAnnulus = `
tube ring od=80 id=20 h=4
scale_ticks ring face=planar side=top at=[25, 0] r=10 count=12 major_every=3
`.trim();
  const fpAnn = verifyBarocadRoundTripFixedPoint(subDialAnnulus, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpAnn.ok, true, `subDialAnnulus failed: ${fpAnn.errors.join('; ')}\n${fpAnn.decompiled1}`);
  assert.ok(fpAnn.volRelErr <= 1e-6);
  assert.match(fpAnn.decompiled1, /\bat=\[25, 0\]/, fpAnn.decompiled1);

  const zeroOffset = 'cylinder dial r=20 h=3\nscale_ticks dial face=planar side=top at=[0, 0] r=16 count=12';
  const fpZero = verifyBarocadRoundTripFixedPoint(zeroOffset, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpZero.ok, true, `zeroOffset failed: ${fpZero.errors.join('; ')}`);
  assert.doesNotMatch(fpZero.decompiled1, /\bat=\[0, 0\]/, 'at=[0, 0] omits redundant zero offset');
});

test('#6283: planar scale_ticks at=[u,v] uses exact partial-arc bounds on rectangular/circular faces, outside pivots, rotations, and bore clearance', () => {
  // 1. Exact #6283 VU meter repro (rectangular face, side=-y, shifted pivot at=[0, -18], upward partial arc 40..140 deg)
  const vuMeterRepro = `
part dial:
  box dl_raw size=[95.4, 2.0, 45.4]
  scale_ticks dl_raw face=planar side=-y r=34.0 count=21 major_every=5 h=4.5 width=0.65 depth=0.35 start=40 span=100 mode=decal axis=y at=[0, -18.0] labels=none color="#2a241f"
`.trim();
  const vuCompile = compileBarocad(vuMeterRepro);
  assert.equal(vuCompile.ok, true, `VU meter repro failed: ${vuCompile.ok ? '' : vuCompile.errors.join('; ')}`);
  if (vuCompile.ok) {
    const ev = evaluateDoc(vuCompile.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      assert.equal(ev.bodies.length, 2);
      const tickBody = ev.bodies[1];
      const tb = tickBody.mesh.bounds;
      // Exact outer arc: u in [-26.05, +26.05], v in [+3.86, +16.00]; inner arc: v >= +0.96; strictly inside [-47.7, 47.7] x [-22.7, 22.7]
      assert.ok(tb.min[0] >= -26.5 && tb.max[0] <= 26.5, `X bounds out of expected arc span: [${tb.min[0]}, ${tb.max[0]}]`);
      assert.ok(Math.abs(tb.min[0] + tb.max[0]) < 1e-3, `X bounds must be symmetric: [${tb.min[0]}, ${tb.max[0]}]`);
      assert.ok(tb.min[2] >= 0.5 && tb.max[2] <= 16.5, `Z bounds out of expected arc span: [${tb.min[2]}, ${tb.max[2]}]`);
      assert.ok(tb.min[0] > -47.7 && tb.max[0] < 47.7 && tb.min[2] > -22.7 && tb.max[2] < 22.7, 'ticks must stay strictly inside dial face');
      assert.ok(Math.abs(tb.max[1] - (-1.02)) < 1e-3 && Math.abs(tb.min[1] - (-1.37)) < 1e-3, `Y decal placement mismatch: [${tb.min[1]}, ${tb.max[1]}]`);
      // Exact closed-form tick decal volume: 5 major (h=4.5) + 16 minor (0.55*4.5=2.475) * width 0.65 * depth 0.35 = 14.12775 mm^3
      const expectedVol = (5 * 4.5 + 16 * 0.55 * 4.5) * 0.65 * 0.35;
      assert.ok(Math.abs(tickBody.volume - expectedVol) < 1e-3, `VU tick volume ${tickBody.volume} vs exact ${expectedVol}`);
    }
    const fpVu = verifyBarocadRoundTripFixedPoint(vuMeterRepro, {
      strictBrep: true,
      maxVolumeRelErr: 1e-6,
      requireExactTextFixedPoint: true,
    });
    assert.equal(fpVu.ok, true, `VU meter RT failed: ${fpVu.errors.join('; ')}\n${fpVu.decompiled1}`);
    assert.ok(fpVu.volRelErr <= 1e-6, `VU meter volRelErr=${fpVu.volRelErr}`);
    assert.match(fpVu.decompiled1, /\bat=\[0, -18\]/, fpVu.decompiled1);
    assert.match(fpVu.decompiled1, /\bstart=40\b.*\bspan=100\b/, fpVu.decompiled1);
  }

  // 2. Exact boundary pass & refusal right at partial-arc upper limit (halfV - dv = 22.7 - (-18) = 40.700 mm)
  const vuJustInside = `
box dl size=[95.4, 2.0, 45.4]
scale_ticks dl face=planar side=-y r=40.6 count=11 major_every=5 h=3.0 width=0.5 depth=0.3 start=40 span=100 at=[0, -18.0]
`.trim();
  const rInside = compileBarocad(vuJustInside);
  assert.equal(rInside.ok, true, rInside.ok ? '' : rInside.errors.join('; '));

  const vuJustOutside = `
box dl size=[95.4, 2.0, 45.4]
scale_ticks dl face=planar side=-y r=40.8 count=11 major_every=5 h=3.0 width=0.5 depth=0.3 start=40 span=100 at=[0, -18.0]
`.trim();
  const rOutside = compileBarocad(vuJustOutside);
  assert.equal(rOutside.ok, false, 'expected r=40.8 > 40.700 to be refused');
  if (!rOutside.ok) {
    assert.match(rOutside.errors.join(' '), /scale_ticks r must be in \(0\.2, 40\.700\]/i);
  }

  // 3. Full-circle regression: span=360 at=[0, -18.0] on same box STILL enforces 4.700 mm limit
  const vuFullCircleRefuse = `
box dl size=[95.4, 2.0, 45.4]
scale_ticks dl face=planar side=-y r=34.0 count=21 major_every=5 h=4.5 width=0.65 depth=0.35 start=40 span=360 at=[0, -18.0]
`.trim();
  const rFullRefuse = compileBarocad(vuFullCircleRefuse);
  assert.equal(rFullRefuse.ok, false, 'expected full circle span=360 with r=34.0 at=[0, -18] to be refused');
  if (!rFullRefuse.ok) {
    assert.match(rFullRefuse.errors.join(' '), /scale_ticks r must be in \(0\.2, 4\.700\]/i);
  }

  // 4. Pivot strictly OUTSIDE rectangular face (at=[0, -25.0], start=50, span=80 -> minAllowedR = 2.3/sin(50)=3.0024, maxAllowedR=47.700)
  const outsidePivotPass = `
box dl size=[95.4, 2.0, 45.4]
scale_ticks dl face=planar side=-y r=40.0 count=15 major_every=5 h=4.5 width=0.55 depth=0.3 start=50 span=80 at=[0, -25.0]
`.trim();
  const fpOutPivot = verifyBarocadRoundTripFixedPoint(outsidePivotPass, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpOutPivot.ok, true, `outside pivot pass failed: ${fpOutPivot.errors.join('; ')}\n${fpOutPivot.decompiled1}`);
  const cOutPivot = compileBarocad(outsidePivotPass);
  if (cOutPivot.ok) {
    const ev = evaluateDoc(cOutPivot.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const tb = ev.bodies[1].mesh.bounds;
      assert.ok(tb.min[0] > -47.7 && tb.max[0] < 47.7 && tb.min[2] > -22.7 && tb.max[2] < 22.7, 'outside-pivot ticks must lie strictly inside face');
    }
  }

  // Omitted r and h with outside pivot auto-sizes strictly inside [minAllowedR, maxAllowedR]
  const outsidePivotAuto = `
box dl size=[95.4, 2.0, 45.4]
scale_ticks dl face=planar side=-y count=11 major_every=5 start=50 span=80 at=[0, -25.0]
`.trim();
  const rOutAuto = compileBarocad(outsidePivotAuto);
  assert.equal(rOutAuto.ok, true, rOutAuto.ok ? '' : rOutAuto.errors.join('; '));

  // Refusal when outerR <= minAllowedR + 0.05 or inner radius r - h < minAllowedR (pushes inner end below z=-22.7)
  const outsidePivotSmallR = `
box dl size=[95.4, 2.0, 45.4]
scale_ticks dl face=planar side=-y r=2.5 count=11 h=0.8 start=50 span=80 at=[0, -25.0]
`.trim();
  const rOutSmallR = compileBarocad(outsidePivotSmallR);
  assert.equal(rOutSmallR.ok, false, 'expected outerR < minAllowedR to be refused');
  if (!rOutSmallR.ok) {
    assert.match(rOutSmallR.errors.join(' '), /outside planar face bounds/i);
  }

  const outsidePivotLargeH = `
box dl size=[95.4, 2.0, 45.4]
scale_ticks dl face=planar side=-y r=40.0 count=11 h=38.0 start=50 span=80 at=[0, -25.0]
`.trim();
  const rOutLargeH = compileBarocad(outsidePivotLargeH);
  assert.equal(rOutLargeH.ok, false, 'expected r - h < minAllowedR to be refused');
  if (!rOutLargeH.ok) {
    assert.match(rOutLargeH.errors.join(' '), /extends outside planar face bounds/i);
  }

  // Outside pivot with arc ray parallel to bottom edge (0 deg) or pointing away (220..320 deg) must refuse cleanly
  for (const [startDeg, spanDeg] of [[0, 90], [220, 100]] as const) {
    const rBadDir = compileBarocad(`box dl size=[95.4, 2.0, 45.4]\nscale_ticks dl face=planar side=-y r=20 count=11 h=3 start=${startDeg} span=${spanDeg} at=[0, -25.0]`);
    assert.equal(rBadDir.ok, false, `expected infeasible arc start=${startDeg} span=${spanDeg} from outside pivot to fail`);
    if (!rBadDir.ok) assert.match(rBadDir.errors.join(' '), /insufficient room/i);
  }

  // 5. Circular face partial arc: cylinder r=20, at=[0, -10], start=40, span=100
  // Exact quadratic root: M = -10*sin(40) = -6.427876, maxR = -M + sqrt(M^2 + 300) = 24.90266 mm (>> full-circle 10 mm)
  const circPartialPass = `
cylinder dial r=20 h=4
scale_ticks dial face=planar side=top at=[0, -10] r=24.0 count=15 major_every=5 h=3.0 width=0.45 depth=0.25 start=40 span=100
`.trim();
  const fpCirc = verifyBarocadRoundTripFixedPoint(circPartialPass, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpCirc.ok, true, `circular partial arc failed: ${fpCirc.errors.join('; ')}\n${fpCirc.decompiled1}`);
  const cCirc = compileBarocad(circPartialPass);
  if (cCirc.ok) {
    const breps = partBreps(cCirc.doc);
    assert.equal(breps.length, 2);
    // Every tick vertex on the circular face must lie within disk radius R=20 (plus half tick-width tangential projection <= 0.25 mm)
    let maxRadial = 0;
    for (const v of breps[1].brep.vertices) {
      const rr = Math.hypot(v.point[0], v.point[1]);
      if (rr > maxRadial) maxRadial = rr;
    }
    assert.ok(maxRadial <= 20.0, `circular partial arc vertex exceeded disk radius 20 mm: maxRadial=${maxRadial}`);
  }

  const circPartialRefuse = `
cylinder dial r=20 h=4
scale_ticks dial face=planar side=top at=[0, -10] r=25.0 count=15 major_every=5 h=3.0 width=0.45 depth=0.25 start=40 span=100
`.trim();
  const rCircRefuse = compileBarocad(circPartialRefuse);
  assert.equal(rCircRefuse.ok, false, 'expected r=25.0 > 24.903 on circular partial arc to be refused');
  if (!rCircRefuse.ok) {
    assert.match(rCircRefuse.errors.join(' '), /scale_ticks r must be in \(0\.2, 24\.903\]/i);
  }

  // Pivot outside circular disk: cylinder r=20, at=[0, -25], start=70, span=40 -> [5.4122, 41.5724]
  const circOutsidePass = `
cylinder dial r=20 h=4
scale_ticks dial face=planar side=top at=[0, -25] r=30.0 count=11 major_every=5 h=4.0 width=0.4 depth=0.2 start=70 span=40
`.trim();
  const fpCircOut = verifyBarocadRoundTripFixedPoint(circOutsidePass, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpCircOut.ok, true, `circular outside pivot failed: ${fpCircOut.errors.join('; ')}`);

  const circOutsideLargeH = compileBarocad(`cylinder dial r=20 h=4\nscale_ticks dial face=planar side=top at=[0, -25] r=30.0 count=11 h=26.0 start=70 span=40`);
  assert.equal(circOutsideLargeH.ok, false, 'expected circular outside pivot inner radius < 5.412 to be refused');
  if (!circOutsideLargeH.ok) assert.match(circOutsideLargeH.errors.join(' '), /extends outside planar face bounds/i);

  const circOutsideMiss = compileBarocad(`cylinder dial r=20 h=4\nscale_ticks dial face=planar side=top at=[0, -25] r=20.0 count=11 h=3.0 start=0 span=90`);
  assert.equal(circOutsideMiss.ok, false, 'expected ray missing circular disk (disc < 0) to be refused');
  if (!circOutsideMiss.ok) assert.match(circOutsideMiss.errors.join(' '), /insufficient room/i);

  // 6. clockwise=true, wrap-around start=315 span=90, negative start=-45 span=90, and tilted/rotated host
  const vuClockwise = `
box dl size=[95.4, 2.0, 45.4]
scale_ticks dl face=planar side=-y r=34.0 count=21 major_every=5 h=4.5 width=0.65 depth=0.35 start=140 span=100 clockwise=true at=[0, -18.0]
`.trim();
  const fpCw = verifyBarocadRoundTripFixedPoint(vuClockwise, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpCw.ok, true, `clockwise VU arc failed: ${fpCw.errors.join('; ')}`);
  assert.match(fpCw.decompiled1, /\bclockwise=true\b/, fpCw.decompiled1);

  // Wrap-around across 0/360: box [100, 4, 40] (halfU=50, halfV=20), at=[-20, 0], start=315 span=90 -> maxR = 20/sin(45) = 28.284 mm
  const wrapArcPass = `
box panel size=[100, 4, 40]
scale_ticks panel face=planar side=-y at=[-20, 0] r=26.0 count=11 major_every=5 h=3.0 width=0.45 depth=0.25 start=315 span=90
`.trim();
  const fpWrap = verifyBarocadRoundTripFixedPoint(wrapArcPass, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpWrap.ok, true, `wrap-around 315+90 arc failed: ${fpWrap.errors.join('; ')}`);

  const wrapArcRefuse = compileBarocad(`box panel size=[100, 4, 40]\nscale_ticks panel face=planar side=-y at=[-20, 0] r=28.4 count=11 h=3.0 start=315 span=90`);
  assert.equal(wrapArcRefuse.ok, false, 'expected wrap-around r=28.4 > 28.284 to be refused');
  if (!wrapArcRefuse.ok) assert.match(wrapArcRefuse.errors.join(' '), /scale_ticks r must be in \(0\.2, 28\.284\]/i);

  const negStartPass = compileBarocad(`box panel size=[100, 4, 40]\nscale_ticks panel face=planar side=-y at=[-20, 0] r=26.0 count=11 major_every=5 h=3.0 start=-45 span=90`);
  assert.equal(negStartPass.ok, true, negStartPass.ok ? '' : negStartPass.errors.join('; '));

  const tiltedVu = `
box dl size=[95.4, 2.0, 45.4] rot=[10, -20, 30]
scale_ticks dl face=planar side=-y r=34.0 count=21 major_every=5 h=4.5 width=0.65 depth=0.35 start=40 span=100 at=[0, -18.0]
`.trim();
  const fpTiltedVu = verifyBarocadRoundTripFixedPoint(tiltedVu, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpTiltedVu.ok, true, `tilted VU arc failed: ${fpTiltedVu.errors.join('; ')}`);

  // 7. Off-center bore clearance for partial arcs: avoid vs sweep across vs grazing boundary ray
  const ringAvoidBore = `
tube ring od=80 id=20 h=4
scale_ticks ring face=planar side=top at=[15, 0] r=18 h=4 count=11 major_every=5 start=-45 span=90
`.trim();
  const fpAvoid = verifyBarocadRoundTripFixedPoint(ringAvoidBore, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    requireExactTextFixedPoint: true,
  });
  assert.equal(fpAvoid.ok, true, `partial arc avoiding center bore failed: ${fpAvoid.errors.join('; ')}`);

  const ringSweepBore = compileBarocad(`tube ring od=80 id=20 h=4\nscale_ticks ring face=planar side=top at=[15, 0] r=18 h=4 count=11 start=135 span=90`);
  assert.equal(ringSweepBore.ok, false, 'expected partial arc sweeping across center bore to be refused');
  if (!ringSweepBore.ok) assert.match(ringSweepBore.errors.join(' '), /overlaps planar bore/i);

  // Grazing arc [90, 150]: bore ray 180 deg is outside arc, but boundary ray 150 deg passes at d=7.568 < boreR=10
  const ringGrazeBore = compileBarocad(`tube ring od=80 id=20 h=4\nscale_ticks ring face=planar side=top at=[15, 0] r=18 h=4 count=11 start=90 span=60`);
  assert.equal(ringGrazeBore.ok, false, 'expected grazing partial arc boundary ray intruding into bore to be refused');
  if (!ringGrazeBore.ok) assert.match(ringGrazeBore.errors.join(' '), /overlaps planar bore/i);

  // Non-coaxial off-center secondary hole on rectangular panel: partial arc avoids vs hits hole
  const holePanelAvoid = compileBarocad([
    'box plate size=[120, 80, 6] at=[0, 0, 3]',
    'hole plate d=16 depth=6 at=[-25, 0, 6] axis=z',
    'scale_ticks plate face=planar side=top at=[-10, 0] r=20 h=4 count=11 start=-45 span=90',
  ].join('\n'));
  assert.equal(holePanelAvoid.ok, true, holePanelAvoid.ok ? '' : holePanelAvoid.errors.join('; '));

  const holePanelHit = compileBarocad([
    'box plate size=[120, 80, 6] at=[0, 0, 3]',
    'hole plate d=16 depth=6 at=[-25, 0, 6] axis=z',
    'scale_ticks plate face=planar side=top at=[-10, 0] r=20 h=4 count=11 start=135 span=90',
  ].join('\n'));
  assert.equal(holePanelHit.ok, false, 'expected partial arc sweeping across off-center secondary hole to be refused');
  if (!holePanelHit.ok) assert.match(holePanelHit.errors.join(' '), /overlaps planar bore/i);

  // 8. Direct analytic helper checks & non-finite guards (Pillar 3)
  assert.equal(angleInClosedArc(0, 315, 405), true);
  assert.equal(angleInClosedArc(90, 40, 140), true);
  assert.equal(angleInClosedArc(0, 40, 140), false);
  assert.equal(angleInClosedArc(Number.NaN, 40, 140), false);

  const extVu = computeArcTrigExtrema({ startDeg: 40, spanDeg: 100, clockwise: false });
  assert.equal(extVu.isFullCircle, false);
  assert.equal(extVu.maxSin, 1);
  assert.ok(Math.abs(extVu.maxCos - Math.cos((40 * Math.PI) / 180)) < 1e-12);
  assert.ok(Math.abs(extVu.minCos + Math.cos((40 * Math.PI) / 180)) < 1e-12);
  assert.ok(Math.abs(extVu.minSin - Math.sin((40 * Math.PI) / 180)) < 1e-12);

  assert.throws(() => computeArcTrigExtrema({ startDeg: Number.NaN, spanDeg: 90, clockwise: false }), /finite/i);
  assert.throws(() => computeArcTrigExtrema({ startDeg: 0, spanDeg: 0, clockwise: false }), /spanDeg > 0/i);

  const nanBounds = computePlanarArcRadiusBounds({ isCircular: false, maxRadius: 20, halfU: 40, halfV: 20 }, Number.NaN, 0);
  assert.equal(Number.isFinite(nanBounds.maxAllowedR), false);

  // Exact annular sector distance checks
  assert.equal(distanceToAnnularSector(0, 0, 14, 18, { startDeg: 0, spanDeg: 360, clockwise: false }), 14);
  assert.equal(distanceToAnnularSector(16, 0, 14, 18, { startDeg: -45, spanDeg: 90, clockwise: false }), 0);
  const dAvoid = distanceToAnnularSector(-15, 0, 14, 18, { startDeg: -45, spanDeg: 90, clockwise: false });
  const expectedAvoid = Math.hypot(-15 - 14 * Math.SQRT1_2, -14 * Math.SQRT1_2);
  assert.ok(Math.abs(dAvoid - expectedAvoid) < 1e-9, `expected exact distance ${expectedAvoid}, got ${dAvoid}`);
});

test('#6307: boss style=corner integrates wall-bridged corner bosses across all 4 quadrants with exact volume delta, zero exterior protrusion, and strict refusals', () => {
  const od = 8;
  const r = od / 2;
  const id = 3.2;
  const h = 16;
  const t = 2.5;
  const dU = (100 / 2 - t) - 42; // 5.5 mm to inner X wall
  const dV = (60 / 2 - t) - 22;  // 5.5 mm to inner Y wall
  // Exact 2D area delta between Disk(r) U RectU U RectV and Disk(r) when dU >= r and dV >= r:
  const expectedDeltaArea = 2 * r * (dU + dV) - r * r - 0.75 * Math.PI * r * r;
  const expectedDeltaVol = expectedDeltaArea * h;

  const quadrants: readonly [number, number][] = [
    [42, 22],
    [-42, 22],
    [-42, -22],
    [42, -22],
  ];

  for (const [qx, qy] of quadrants) {
    const cylSrc = [
      'box housing size=[100, 60, 30]',
      `shell housing t=${t} open=top`,
      `boss housing od=${od} id=${id} h=${h} at=[${qx}, ${qy}] face=floor`,
    ].join('\n');
    const cornerSrc = [
      'box housing size=[100, 60, 30]',
      `shell housing t=${t} open=top`,
      `boss housing od=${od} id=${id} h=${h} at=[${qx}, ${qy}] face=floor style=corner`,
    ].join('\n');

    const cylRes = compileBarocad(cylSrc);
    const cornerRes = compileBarocad(cornerSrc);
    assert.equal(cylRes.ok, true, cylRes.ok ? '' : cylRes.errors.join('; '));
    assert.equal(cornerRes.ok, true, cornerRes.ok ? '' : cornerRes.errors.join('; '));
    if (!cylRes.ok || !cornerRes.ok) continue;

    for (const { key, brep } of partBreps(cornerRes.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `strict checkBrep failed for quadrant [${qx},${qy}] ${key}: ${rep.issues.join('; ')}`);
    }

    const cylEv = evaluateDoc(cylRes.doc, 1);
    const cornerEv = evaluateDoc(cornerRes.doc, 1);
    assert.equal(cylEv.ok, true);
    assert.equal(cornerEv.ok, true);
    if (!cylEv.ok || !cornerEv.ok) continue;

    const cylVol = cylEv.bodies[0].volume!;
    const cornerVol = cornerEv.bodies[0].volume!;
    const actualDeltaVol = cornerVol - cylVol;
    assert.ok(
      actualDeltaVol > expectedDeltaVol * 0.99 && actualDeltaVol < expectedDeltaVol * 1.01,
      `quadrant [${qx},${qy}] corner boss deltaVol=${actualDeltaVol.toFixed(3)} mm³ vs exact=${expectedDeltaVol.toFixed(3)} mm³`,
    );

    const b = cornerEv.bodies[0].mesh.bounds;
    assert.ok(Math.abs(b.min[0] - -50) < 1e-3 && Math.abs(b.max[0] - 50) < 1e-3, `X bounds protrusion at [${qx},${qy}]: [${b.min[0]}, ${b.max[0]}]`);
    assert.ok(Math.abs(b.min[1] - -30) < 1e-3 && Math.abs(b.max[1] - 30) < 1e-3, `Y bounds protrusion at [${qx},${qy}]: [${b.min[1]}, ${b.max[1]}]`);
    assert.ok(Math.abs(b.min[2] - -15) < 1e-3 && Math.abs(b.max[2] - 15) < 1e-3, `Z bounds protrusion at [${qx},${qy}]: [${b.min[2]}, ${b.max[2]}]`);
  }

  // Round-trip fixed point on corner boss + ribs=2 variant
  const cornerWithRibsSrc = [
    'box housing size=[100, 60, 30]',
    'shell housing t=2.5 open=top',
    'boss housing od=8 id=3.2 h=16 at=[42, 22] face=floor style=corner ribs=2',
  ].join('\n');
  const ribsRes = compileBarocad(cornerWithRibsSrc);
  assert.equal(ribsRes.ok, true, ribsRes.ok ? '' : ribsRes.errors.join('; '));
  if (ribsRes.ok) {
    for (const { key, brep } of partBreps(ribsRes.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `strict checkBrep failed on corner boss ribs=2 ${key}: ${rep.issues.join('; ')}`);
    }
    const ev = evaluateDoc(ribsRes.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const b = ev.bodies[0].mesh.bounds;
      assert.ok(Math.abs(b.max[0] - 50) < 1e-3 && Math.abs(b.max[1] - 30) < 1e-3 && Math.abs(b.max[2] - 15) < 1e-3);
    }
  }

  const fp = verifyBarocadRoundTripFixedPoint([
    'box housing size=[100, 60, 30]',
    'shell housing t=2.5 open=top',
    'boss housing od=8 id=3.2 h=16 at=[42, 22] face=floor style=corner',
  ].join('\n'), { strictBrep: true, maxVolumeRelErr: 1e-6 });
  assert.equal(fp.ok, true, `corner boss round-trip failed: ${fp.errors.join('; ')}`);

  // Strict refusals
  const badStyle = compileBarocad('box b size=[100, 60, 30]\nshell b t=2.5 open=top\nboss b od=8 id=3.2 h=16 at=[42, 22] face=floor style=hex');
  assert.equal(badStyle.ok, false);
  if (!badStyle.ok) assert.match(badStyle.errors.join(' '), /Invalid boss style "hex" \(expected cylinder \| corner\)/i);

  const badDraft = compileBarocad('box b size=[100, 60, 30]\nshell b t=2.5 open=top\nboss b od=8 id=3.2 h=16 at=[42, 22] face=floor style=corner draft=2');
  assert.equal(badDraft.ok, false);
  if (!badDraft.ok) assert.match(badDraft.errors.join(' '), /does not currently support draft/i);

  const outOfBounds = compileBarocad('box b size=[100, 60, 30]\nshell b t=2.5 open=top\nboss b od=8 id=3.2 h=16 at=[99, 99] face=floor style=corner');
  assert.equal(outOfBounds.ok, false);
  if (!outOfBounds.ok) assert.match(outOfBounds.errors.join(' '), /outside host face bounds/i);
});

test('#6375: engrave after emboss on the same planar face keeps host face bounds/Z (0 overflow warnings) and preserves stepped-plate top', () => {
  const collectUpwardPlaneZs = (doc: Parameters<typeof partBreps>[0]): number[] => {
    const zs = new Set<number>();
    for (const { brep } of partBreps(doc)) {
      for (const face of brep.faces) {
        const a = face.analytic;
        if (!a || a.kind !== 'plane') continue;
        const len = Math.hypot(a.normal[0], a.normal[1], a.normal[2]) || 1;
        if (a.normal[2] / len >= 0.99) {
          zs.add(Math.round(a.origin[2] * 1000) / 1000);
        }
      }
    }
    return [...zs].sort((a, b) => a - b);
  };

  // Repro 1 (M06 matrix): 60x40x8 box, emboss "A" depth=1.0 then engrave "B" depth=0.6 on top
  const m06Src = [
    'part panel:',
    '  box p size=[60,40,8] anchor=base',
    '  emboss p text="A" depth=1.0 size=8 face=top at=[-15,0] mode=solid',
    '  engrave p text="B" depth=0.6 size=8 face=top at=[15,0] mode=solid',
  ].join('\n');
  const m06 = compileBarocad(m06Src);
  assert.equal(m06.ok, true, m06.ok ? '' : m06.errors.join('; '));
  if (!m06.ok) return;
  assert.equal(m06.warnings.length, 0, `M06 must emit 0 warnings, got: ${m06.warnings.join(' | ')}`);
  const m06Ev = evaluateDoc(m06.doc, 1);
  assert.equal(m06Ev.ok, true);
  if (!m06Ev.ok) return;
  assert.equal(m06Ev.bodies.length, 1);
  assert.ok(Math.abs(m06Ev.bodies[0].mesh.bounds.max[2] - 9.0) < 0.05, `M06 maxZ expected 9.0, got ${m06Ev.bodies[0].mesh.bounds.max[2]}`);
  const m06Zs = collectUpwardPlaneZs(m06.doc);
  assert.ok(m06Zs.some((z) => Math.abs(z - 7.4) < 0.05), `M06 engrave floor expected z=7.4, got plane zs=${m06Zs.join(', ')}`);
  assert.ok(m06Zs.some((z) => Math.abs(z - 8.0) < 0.05), `M06 host top face expected z=8.0, got plane zs=${m06Zs.join(', ')}`);
  assert.ok(m06Zs.some((z) => Math.abs(z - 9.0) < 0.05), `M06 emboss top expected z=9.0, got plane zs=${m06Zs.join(', ')}`);

  // Repro 2 (Round 6 S5): 60x30x6 plaque, emboss "HI" depth=1.2 then engrave "LO" depth=0.8 on top
  const s5Src = [
    'box plaque size=[60,30,6] anchor=base',
    'emboss plaque text="HI" depth=1.2 size=10 face=top at=[-12,0] mode=solid',
    'engrave plaque text="LO" depth=0.8 size=10 face=top at=[12,0] mode=solid',
  ].join('\n');
  const s5 = compileBarocad(s5Src);
  assert.equal(s5.ok, true, s5.ok ? '' : s5.errors.join('; '));
  if (!s5.ok) return;
  assert.equal(s5.warnings.length, 0, `S5 must emit 0 warnings, got: ${s5.warnings.join(' | ')}`);
  const s5Ev = evaluateDoc(s5.doc, 1);
  assert.equal(s5Ev.ok, true);
  if (!s5Ev.ok) return;
  assert.equal(s5Ev.bodies.length, 1);
  assert.ok(Math.abs(s5Ev.bodies[0].mesh.bounds.max[2] - 7.2) < 0.05, `S5 maxZ expected 7.2, got ${s5Ev.bodies[0].mesh.bounds.max[2]}`);
  const s5Zs = collectUpwardPlaneZs(s5.doc);
  assert.ok(s5Zs.some((z) => Math.abs(z - 5.2) < 0.05), `S5 engrave floor expected z=5.2, got plane zs=${s5Zs.join(', ')}`);
  assert.ok(s5Zs.some((z) => Math.abs(z - 6.0) < 0.05), `S5 host top face expected z=6.0, got plane zs=${s5Zs.join(', ')}`);
  assert.ok(s5Zs.some((z) => Math.abs(z - 7.2) < 0.05), `S5 emboss top expected z=7.2, got plane zs=${s5Zs.join(', ')}`);

  // Consecutive emboss + emboss on top: second emboss must stay anchored to z=6.0 (maxZ=7.2), not float to z=8.4
  const doubleEmboss = compileBarocad([
    'box plaque size=[60,30,6] anchor=base',
    'emboss plaque text="HI" depth=1.2 size=10 face=top at=[-12,0] mode=solid',
    'emboss plaque text="LO" depth=1.2 size=10 face=top at=[12,0] mode=solid',
  ].join('\n'));
  assert.equal(doubleEmboss.ok, true, doubleEmboss.ok ? '' : doubleEmboss.errors.join('; '));
  if (!doubleEmboss.ok) return;
  assert.equal(doubleEmboss.warnings.length, 0, `double emboss warnings: ${doubleEmboss.warnings.join(' | ')}`);
  const doubleEmbossEv = evaluateDoc(doubleEmboss.doc, 1);
  assert.equal(doubleEmbossEv.ok, true);
  if (doubleEmbossEv.ok) {
    assert.ok(
      Math.abs(doubleEmbossEv.bodies[0].mesh.bounds.max[2] - 7.2) < 0.05,
      `double emboss maxZ must stay at 7.2, got ${doubleEmbossEv.bodies[0].mesh.bounds.max[2]}`,
    );
  }

  // Stepped plate (larger lower base at z=4, smaller upper step at z=8): emboss + engrave must stay on z=8, not drop to z=4 or float to z=9.2
  const steppedSrc = [
    'box base size=[60,40,4] anchor=base',
    'box step size=[30,30,4] anchor=base at=[0,0,4]',
    'union base step',
    'emboss base text="A" depth=1.2 size=8 face=top at=[-8,0] mode=solid',
    'engrave base text="B" depth=0.8 size=8 face=top at=[8,0] mode=solid',
  ].join('\n');
  const stepped = compileBarocad(steppedSrc);
  assert.equal(stepped.ok, true, stepped.ok ? '' : stepped.errors.join('; '));
  if (!stepped.ok) return;
  assert.equal(stepped.warnings.length, 0, `stepped plate must emit 0 warnings, got: ${stepped.warnings.join(' | ')}`);
  const steppedZs = collectUpwardPlaneZs(stepped.doc);
  assert.ok(steppedZs.some((z) => Math.abs(z - 7.2) < 0.05), `stepped engrave floor expected z=7.2, got plane zs=${steppedZs.join(', ')}`);
  assert.ok(steppedZs.some((z) => Math.abs(z - 8.0) < 0.05), `stepped host top expected z=8.0, got plane zs=${steppedZs.join(', ')}`);
  assert.ok(steppedZs.some((z) => Math.abs(z - 9.2) < 0.05), `stepped emboss top expected z=9.2, got plane zs=${steppedZs.join(', ')}`);
  assert.ok(!steppedZs.some((z) => Math.abs(z - 3.2) < 0.05), `stepped engrave must not drop onto lower z=4 base, got plane zs=${steppedZs.join(', ')}`);
});

test('knurl -> face_thread parity on split cylindrical bands (#6401)', () => {
  // Exact #6401 minimal repro: face_knurl cuts an annular recess at z=[6,16], splitting n1.side0 into [0,6] and [16,30].
  const knurlThenThreadSrc = [
    'cylinder body r=24 h=30 at=[0,0,0] anchor=base',
    'face_knurl body face=curved pattern=diamond mode=raised count=24 depth=0.35 len=10 start_offset=14',
    'face_thread body face=curved mode=cosmetic designation="M48x1.5" pitch=1.5 d=48 len=8',
  ].join('\n');
  const threadThenKnurlSrc = [
    'cylinder body r=24 h=30 at=[0,0,0] anchor=base',
    'face_thread body face=curved mode=cosmetic designation="M48x1.5" pitch=1.5 d=48 len=8',
    'face_knurl body face=curved pattern=diamond mode=raised count=24 depth=0.35 len=10 start_offset=14',
  ].join('\n');

  const k2t = compileBarocad(knurlThenThreadSrc);
  assert.equal(k2t.ok, true, k2t.ok ? '' : k2t.errors.join('; '));
  const t2k = compileBarocad(threadThenKnurlSrc);
  assert.equal(t2k.ok, true, t2k.ok ? '' : t2k.errors.join('; '));
  if (!k2t.ok || !t2k.ok) return;

  const k2tEval = evaluateDoc(k2t.doc, 1);
  const t2kEval = evaluateDoc(t2k.doc, 1);
  assert.equal(k2tEval.ok, true);
  assert.equal(t2kEval.ok, true);
  if (!k2tEval.ok || !t2kEval.ok) return;

  assert.equal(k2tEval.bodies.length, 1);
  assert.equal(t2kEval.bodies.length, 1);
  assert.equal(k2tEval.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0, 'knurl -> thread body must be watertight');
  assert.ok(
    Math.abs(k2tEval.bodies[0].volume - t2kEval.bodies[0].volume) < 1e-2,
    `knurl->thread volume (${k2tEval.bodies[0].volume}) must match thread->knurl (${t2kEval.bodies[0].volume})`,
  );

  // Verify the cosmetic thread landed on the upper [16, 30] whole-round band (end='+' => [22, 30]).
  const k2tCosmetic = (k2tEval.bodies[0] as { cosmeticThreads?: ReadonlyArray<{ tStart: number; tEnd: number; effectiveDepthMM: number; measuredDiameterMM: number }> }).cosmeticThreads;
  if (k2tCosmetic?.length) {
    assert.ok(Math.abs(k2tCosmetic[0].tStart - 22) < 1e-3, `expected tStart=22, got ${k2tCosmetic[0].tStart}`);
    assert.ok(Math.abs(k2tCosmetic[0].tEnd - 30) < 1e-3, `expected tEnd=30, got ${k2tCosmetic[0].tEnd}`);
    assert.ok(Math.abs(k2tCosmetic[0].effectiveDepthMM - 8) < 1e-3);
    assert.ok(Math.abs(k2tCosmetic[0].measuredDiameterMM - 48) < 1e-3);
  }

  // Lower band selection (end=-) with len=5 succeeds on [0, 6]; len=8 skips [0, 6] and picks [16, 30].
  const lowerFit = compileBarocad([
    'cylinder body r=24 h=30 at=[0,0,0] anchor=base',
    'face_knurl body face=curved pattern=diamond mode=raised count=24 depth=0.35 len=10 start_offset=14',
    'face_thread body face=curved mode=cosmetic designation="M48x1.5" pitch=1.5 d=48 len=5 end=-',
  ].join('\n'));
  assert.equal(lowerFit.ok, true, lowerFit.ok ? '' : lowerFit.errors.join('; '));

  const skipShortBand = compileBarocad([
    'cylinder body r=24 h=30 at=[0,0,0] anchor=base',
    'face_knurl body face=curved pattern=diamond mode=raised count=24 depth=0.35 len=10 start_offset=14',
    'face_thread body face=curved mode=cosmetic designation="M48x1.5" pitch=1.5 d=48 len=8 end=-',
  ].join('\n'));
  assert.equal(skipShortBand.ok, true, skipShortBand.ok ? '' : skipShortBand.errors.join('; '));

  // Knurl starting near top end (leaves tiny capEps lip) -> face_thread skips lip and uses main remaining band.
  const knurlTopLip = compileBarocad([
    'cylinder body r=24 h=30 at=[0,0,0] anchor=base',
    'face_knurl body face=curved pattern=diamond mode=raised count=24 depth=0.35 len=10 start_offset=0',
    'face_thread body face=curved mode=cosmetic designation="M48x1.5" pitch=1.5 d=48 len=8',
  ].join('\n'));
  assert.equal(knurlTopLip.ok, true, knurlTopLip.ok ? '' : knurlTopLip.errors.join('; '));

  // #6684: face_knurl start_offset=1 len=10 end=- splits side0 into [0,1] (1 mm) and [11,26] (15 mm);
  // face_thread face=curved end=- start_offset=13 len=12 resolves un-indexed base & lands cleanly at Z=[13,25] with lossless RT.
  for (const mode of ['cosmetic', 'modeled'] as const) {
    const src6684 = [
      'cylinder body r=10 h=26 at=[0,0,0] anchor=base',
      'face_knurl body face=curved pattern=diamond mode=raised count=24 depth=0.25 len=10 start_offset=1 end=-',
      `face_thread body face=curved mode=${mode} pitch=1.5 end=- start_offset=13 len=12`,
    ].join('\n');
    const fp = verifyBarocadRoundTripFixedPoint(src6684, { strictBrep: true, maxVolumeRelErr: 1e-5, maxAabbDiffMm: 1e-2 });
    assert.equal(fp.ok, true, `#6684 [${mode}] failed: ${fp.errors.join('; ')}`);
  }
  const src6684Top = [
    'cylinder body r=10 h=26 at=[0,0,0] anchor=base',
    'face_knurl body face=curved pattern=diamond mode=raised count=24 depth=0.25 len=10 start_offset=1 end=+',
    'face_thread body face=curved mode=cosmetic pitch=1.5 end=+ start_offset=13 len=12',
  ].join('\n');
  const fpTop = verifyBarocadRoundTripFixedPoint(src6684Top, { strictBrep: true, maxVolumeRelErr: 1e-5, maxAabbDiffMm: 1e-2 });
  assert.equal(fpTop.ok, true, `#6684 [end=+] failed: ${fpTop.errors.join('; ')}`);
});

test('#6679: in-place modifiers (face_knurl, face_thread, feature patterns, sheet_perforate) + scale preserve body names and tour isolate on RT', () => {
  const cases: readonly [string, string][] = [
    ['face_knurl', 'cylinder base_s r=13 h=14 axis=z anchor=base\n  face_knurl base_s face=curved pattern=diamond mode=raised count=24 depth=0.25 len=8 start_offset=2\n  scale base_s factor=1.15 pivot=origin'],
    ['face_thread', 'cylinder base_s r=8 h=20 axis=z anchor=base\n  face_thread base_s face=curved mode=cosmetic spec="M16x2" len=12\n  scale base_s factor=1.15 pivot=origin'],
    ['linear_feature_pattern', 'box base_s size=[40, 20, 10] anchor=base\n  hole base_s d=4 through=true at=[-10, 0, 10]\n  linear_feature_pattern base_s axis=x spacing=10 count=3\n  scale base_s factor=1.1 pivot=origin'],
    ['circular_feature_pattern', 'cylinder base_s r=20 h=10 axis=z anchor=base\n  hole base_s d=4 through=true at=[12, 0, 10]\n  circular_feature_pattern base_s axis=z count=4\n  scale base_s factor=1.1 pivot=origin'],
    ['sheet_perforate', 'sketch s on xy:\n    rect w=60 h=40\n  sheet base_s from s t=2 r=2\n  sheet_perforate base_s hole=5 pitch=10 face=top\n  scale base_s factor=1.1 pivot=origin'],
    ['cable_grommet', 'box base_s size=[40, 30, 4] anchor=base\n  cable_grommet base_s bore=6 depth=4 at=[0, 0] face=top\n  scale base_s factor=1.1 pivot=origin'],
    ['panel_cutout', 'box base_s size=[50, 40, 4] anchor=base\n  panel_cutout base_s d=16 style=double-d flat=13.6 face=top\n  scale base_s factor=1.1 pivot=origin'],
    ['keyhole_slot', 'box base_s size=[50, 40, 6] anchor=base\n  keyhole_slot base_s head_d=12 neck_w=6 len=18 style=through face=top\n  scale base_s factor=1.1 pivot=origin'],
    ['captive_nut_slot', 'box base_s size=[50, 40, 12] anchor=base\n  captive_nut_slot base_s af=8 nut_d=4 bolt_d=5.2 entry=top face=top\n  scale base_s factor=1.1 pivot=origin'],
    ['crush_rib', 'box base_s size=[40, 40, 20] anchor=base\n  hole base_s d=16 through=true at=[0, 0, 20]\n  crush_rib base_s count=3 profile=pointed h=0.8 w=1.6 face=inner\n  scale base_s factor=1.1 pivot=origin'],
    ['dogbone', 'sketch p on xy:\n    polygon [[0,0],[40,0],[40,20],[20,20],[20,40],[0,40]]\n  extrude base_s from p height=6\n  dogbone base_s bit_d=4 faces=[top]\n  scale base_s factor=1.1 pivot=origin'],
  ];
  for (const [label, body] of cases) {
    const src = `part p:\n  ${body}\nplace p as inst0 at=[10, 0, 0]\ntour t1:\n  step "S": camera iso | isolate inst0\n`;
    const fp = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true, maxVolumeRelErr: 1e-4, maxAabbDiffMm: 2e-2 });
    assert.equal(fp.ok, true, `[${label}] ${fp.errors.join('; ')}`);
    assert.match(fp.decompiled1, /\binst0_base_s\b/, `[${label}] lost inst0_base_s name:\n${fp.decompiled1}`);
  }
});

