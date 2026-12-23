// #1569: Injection Mold Parting Line, Draft/Undercut, Core/Cavity Split & Cooling Channel tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MOLD_RESINS,
  analyzeMoldParting,
  splitCoreCavityMesh,
  findOptimalPullDirection,
  designMoldCoolingChannels,
  buildWatertightMoldToolingAssembly,
  renderMoldCrossSectionSvg,
} from '../src/index.ts';
import { booleanAnalytic, brepMassProperties, extrudeProfileWithHoles } from '@barocss/cad/brep';

/** Builds a closed tapered frustum mesh (drafted box) with outward CCW normals. */
function makeDraftedBoxMesh(halfBottom, halfTop, height) {
  const b = halfBottom, t = halfTop, h = height;
  const positions = new Float32Array([
    -b, -b, 0,  b, -b, 0,  b,  b, 0, -b,  b, 0, // 0..3 bottom (z=0)
    -t, -t, h,  t, -t, h,  t,  t, h, -t,  t, h, // 4..7 top (z=h)
  ]);
  const indices = new Uint32Array([
    // bottom (-Z)
    0, 2, 1,  0, 3, 2,
    // top (+Z)
    4, 5, 6,  4, 6, 7,
    // front (-Y)
    0, 1, 5,  0, 5, 4,
    // right (+X)
    1, 2, 6,  1, 6, 5,
    // back (+Y)
    2, 3, 7,  2, 7, 6,
    // left (-X)
    3, 0, 4,  3, 4, 7,
  ]);
  return { positions, indices };
}

/** Builds a closed C-channel (side overhang) mesh along X that has an undercut along +Z but zero undercuts along +Y. */
function makeCChannelMesh() {
  // 2D cross-section in XZ plane extruded along Y in [0, 20]:
  // (0,0)->(20,0)->(20,4)->(6,4)->(6,16)->(20,16)->(20,20)->(0,20)
  const poly = [
    [0, 0], [20, 0], [20, 4], [6, 4],
    [6, 16], [20, 16], [20, 20], [0, 20],
  ];
  const n = poly.length;
  const pos = [];
  for (const [x, z] of poly) pos.push(x, 0, z);  // 0..n-1 (y=0)
  for (const [x, z] of poly) pos.push(x, 20, z); // n..2n-1 (y=20)
  const idx = [];
  // Side walls (outward normals)
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    idx.push(i, j, n + j, i, n + j, n + i);
  }
  // Cap triangulation of C-shape (3 rectangles: bottom flange, web, top flange)
  // Vertices: 0:(0,0),1:(20,0),2:(20,4),3:(6,4),4:(6,16),5:(20,16),6:(20,20),7:(0,20)
  // Split into: [0,1,2,3], [0,3,4,7], [4,5,6,7] -> outward at y=0 is -Y, at y=20 is +Y
  const capQuads = [[0, 1, 2, 3], [0, 3, 4, 7], [4, 5, 6, 7]];
  for (const [a, b, c, d] of capQuads) {
    // y=0 cap (-Y normal -> CW in XZ from +Y, i.e. (a,b,c) has normal (b-a)x(c-a) along -Y)
    idx.push(a, b, c, a, c, d);
    // y=20 cap (+Y normal)
    idx.push(n + a, n + c, n + b, n + a, n + d, n + c);
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

test('#1569 drafted box passes draft analysis with zero undercuts and extracts closed planar parting loop', () => {
  // 5-degree draft wall: halfBottom=20, height=20 -> halfTop = 20 - 20*tan(5°) ≈ 18.25
  const mesh = makeDraftedBoxMesh(20, 18.25, 20);
  const res = analyzeMoldParting(mesh, { pullDirection: [0, 0, 1], minDraftAngleDeg: 2.0 });

  assert.equal(res.undercutTriangleCount, 0);
  assert.equal(res.insufficientDraftAreaMM2, 0);
  assert.ok(res.minDraftObservedDeg >= 4.5 && res.minDraftObservedDeg <= 5.5);
  assert.equal(res.cavityTriangleCount, 10); // top (2) + 4 drafted side walls (8)
  assert.equal(res.coreTriangleCount, 2);    // bottom (2)
  assert.ok(res.partingLoops.length === 1);
  assert.equal(res.partingLoops[0].closed, true);
  assert.equal(res.partingLoops[0].isPlanar, true);
  assert.ok(Math.abs(res.partingLoops[0].lengthMM - 160) < 1e-3); // perimeter 4 * 40 mm
  assert.ok(res.recommendedClampingForceKN > 60 && res.recommendedClampingForceKN < 70); // 1600 mm^2 * 40 MPa = 64 kN
});

test('#1569 ray-occlusion detects undercut inside C-channel along +Z and suggests side-action', () => {
  const cMesh = makeCChannelMesh();
  const zAnalysis = analyzeMoldParting(cMesh, { pullDirection: [0, 0, 1], detectUndercuts: true });

  assert.ok(zAnalysis.undercutTriangleCount >= 2, 'inner top/bottom pocket walls are occluded along Z');
  assert.ok(zAnalysis.undercutAreaMM2 > 100);
  assert.ok(zAnalysis.undercutRegions.length >= 1);

  // Pull along +Y has zero undercuts on a C-channel extruded along Y!
  const opt = findOptimalPullDirection(cMesh, [[0, 0, 1], [0, 1, 0], [1, 0, 0]]);
  assert.deepEqual(opt.bestPullDirection, [0, 1, 0]);
  assert.equal(opt.bestAnalysis.undercutTriangleCount, 0);
});

test('#1569 splitCoreCavityMesh applies polymer shrinkage compensation and builds mold block bounds', () => {
  const mesh = makeDraftedBoxMesh(20, 18, 20);
  const split = splitCoreCavityMesh(mesh, {
    pullDirection: [0, 0, 1],
    shrinkageFactor: MOLD_RESINS.abs.typicalShrinkage, // 0.5%
    steelMarginMM: 25,
  });

  assert.equal(split.cavityMesh.triangleCount, 10);
  assert.equal(split.coreMesh.triangleCount, 2);
  assert.ok(split.cavityMesh.positions.length > 0 && split.coreMesh.positions.length > 0);
  // 40 mm width * 1.005 = 40.2 mm -> half width 20.1 mm -> steel bounds [-45.1, +45.1]
  assert.ok(Math.abs(split.moldBlockBoundsMM[0][0] - (-45.1)) < 1e-3);
  assert.ok(Math.abs(split.moldBlockBoundsMM[1][0] - 45.1) < 1e-3);
});

test('#1569 designMoldCoolingChannels computes turbulent flow, Ballman-Shusman cooling time, and flags laminar warnings', () => {
  const good = designMoldCoolingChannels({
    partBoundsMM: [[-50, -30, 0], [50, 30, 25]],
    wallThicknessMM: 2.5,
    resin: 'abs',
    channelDiameterMM: 8,
    flowRateLPerMin: 5.0,
  });

  assert.ok(good.channels.length >= 4);
  assert.equal(good.isTurbulentFlow, true);
  assert.ok(good.reynoldsNumber > 10_000);
  assert.ok(good.estimatedCoolingTimeSec > 4 && good.estimatedCoolingTimeSec < 25);
  assert.ok(good.estimatedPressureDropBar > 0 && good.estimatedPressureDropBar < 2);
  assert.equal(good.warnings.length, 0);

  const slowFlow = designMoldCoolingChannels({
    partBoundsMM: [[-50, -30, 0], [50, 30, 25]],
    wallThicknessMM: 2.5,
    resin: 'abs',
    channelDiameterMM: 12,
    flowRateLPerMin: 0.6,
    surfaceOffsetMM: 12, // < 1.5D (18 mm)
  });
  assert.equal(slowFlow.isTurbulentFlow, false);
  assert.ok(slowFlow.warnings.length >= 2);
});

test('#1569 compensated surface areas match the returned anisotropic meshes', () => {
  const mesh = makeDraftedBoxMesh(20, 18, 20);
  const result = splitCoreCavityMesh(mesh, { shrinkageFactor: [0.02, 0.01, 0.015] });
  // The bottom's original 1600 mm² must not be reported for the larger surface patch.
  assert.equal(result.analysis.coreAreaMM2, 1600);
  assert.ok(Math.abs(result.coreMesh.areaMM2 - 1648.32) < 0.001);
  for (const half of [result.coreMesh, result.cavityMesh]) {
    let sum = 0;
    for (let i = 0; i < half.indices.length; i += 3) {
      const a = half.indices[i] * 3, b = half.indices[i + 1] * 3, c = half.indices[i + 2] * 3;
      const p = half.positions;
      const x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2];
      const u = p[c] - p[a], v = p[c + 1] - p[a + 1], w = p[c + 2] - p[a + 2];
      sum += Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u) / 2;
    }
    assert.ok(Math.abs(half.areaMM2 - sum) < 1e-6);
  }
  assert.equal(result.representation, 'surface-preview');
  assert.throws(() => splitCoreCavityMesh(mesh, { shrinkageFactor: -1 }), /shrinkage/);
});

test('#1569 watertight 4-body B-Rep Core/Cavity/Slider tooling split (<1e-4 mm parting gap) & conformal cooling SVG', () => {
  const tooling = buildWatertightMoldToolingAssembly({
    partWidthMM: 86,
    partDepthMM: 56,
    partHeightMM: 22,
    wallThicknessMM: 2.5,
    bossOuterRadiusMM: 9,
    throughHoleRadiusMM: 5,
    undercutPocketWidthMM: 18,
    undercutPocketHeightMM: 10,
    resin: 'abs',
    steelMarginMM: 24,
    coolingDiameterMM: 8,
    coolingFlowLPerMin: 5.2,
  });
  assert.equal(tooling.allWatertight, true);
  assert.equal(tooling.brepChecks.part.valid, true);
  assert.equal(tooling.brepChecks.cavity.valid, true);
  assert.equal(tooling.brepChecks.core.valid, true);
  assert.equal(tooling.brepChecks.slider.valid, true);
  assert.ok(tooling.partingGapMM < 1e-4, `partingGapMM=${tooling.partingGapMM}`);
  assert.equal(tooling.cooling.isTurbulentFlow, true);
  assert.equal(tooling.conformalLoops.length, 2);
  assert.ok(tooling.conformalLoops.every(l => l.interferenceFree));
  const svg = renderMoldCrossSectionSvg(tooling);
  assert.ok(svg.startsWith('<svg') && svg.includes('MOLD SPLIT X-Z') && svg.includes('SLIDER +X'));
});

test('buildWatertightMoldToolingAssembly produces solid A-side ceiling steel, shut-off pins, zero pairwise body overlap, and enclosed conformal cooling', () => {
  const asm = buildWatertightMoldToolingAssembly({
    partWidthMM: 80,
    partDepthMM: 60,
    partHeightMM: 24,
    wallThicknessMM: 2.5,
    bossOuterRadiusMM: 6,
    throughHoleRadiusMM: 3,
    undercutPocketWidthMM: 18,
    undercutPocketHeightMM: 10,
    resin: 'abs',
    steelMarginMM: 24,
  });
  assert.equal(asm.allWatertight, true);

  // 1) Ceiling steel probe directly above molded housing (z in [28, 46] mm, 50x40x18 = 36,000 mm^3)
  const roofProbe = extrudeProfileWithHoles({
    id: 'probe',
    outer: [
      { kind: 'line', start: [-25, -20] },
      { kind: 'line', start: [25, -20] },
      { kind: 'line', start: [25, 20] },
      { kind: 'line', start: [-25, 20] },
    ],
    holes: [],
    from: 28,
    height: 18,
  });
  const roofSteel = booleanAnalytic(asm.cavityBlockBrep, roofProbe, 'intersection');
  assert.ok(roofSteel.faces.length >= 6, 'A-side cavity block must have solid ceiling steel above part');
  const roofVol = brepMassProperties(roofSteel, 1).volume;
  assert.ok(Math.abs(roofVol - 36_000) < 1e-2, `expected 36,000 mm^3 solid ceiling steel, got ${roofVol}`);

  // 2) Central through-hole shut-off pin exists as solid steel inside cavityBlockBrep
  const pinProbe = extrudeProfileWithHoles({
    id: 'pin_probe',
    outer: [
      { kind: 'line', start: [-1, -1] },
      { kind: 'line', start: [1, -1] },
      { kind: 'line', start: [1, 1] },
      { kind: 'line', start: [-1, 1] },
    ],
    holes: [],
    from: 2,
    height: 18,
  });
  const pinSteel = booleanAnalytic(asm.cavityBlockBrep, pinProbe, 'intersection');
  const pinVol = brepMassProperties(pinSteel, 1).volume;
  assert.ok(Math.abs(pinVol - 72) < 1e-2, `expected 72 mm^3 shut-off pin steel, got ${pinVol}`);

  // 3) Pairwise intersections among {part, cavity, core, slider} all have zero overlap volume (< 1e-6 mm^3)
  const bodies = [
    ['part', asm.partBrep],
    ['cavity', asm.cavityBlockBrep],
    ['core', asm.coreBlockBrep],
    ['slider', asm.sliderInsertBrep],
  ];
  for (let i = 0; i < bodies.length; i++) {
    for (let j = i + 1; j < bodies.length; j++) {
      const inter = booleanAnalytic(bodies[i][1], bodies[j][1], 'intersection');
      const vol = inter.faces.length === 0 ? 0 : brepMassProperties(inter, 1).volume;
      assert.ok(vol < 1e-6, `${bodies[i][0]} ∩ ${bodies[j][0]} overlap must be 0, got ${vol} mm^3`);
    }
  }

  // 4) Conformal cavity cooling loop lies strictly inside solid ceiling steel
  const cavLoop = asm.conformalLoops.find(l => l.half === 'cavity');
  assert.ok(cavLoop !== undefined);
  assert.equal(cavLoop.interferenceFree, true);
  const ph = 24 * (1 + asm.shrinkageApplied);
  const rCool = cavLoop.diameterMM * 0.5;
  assert.ok(cavLoop.zLevelMM - rCool > ph, `cavity cooling loop cuts into part: z=${cavLoop.zLevelMM}, ph=${ph}`);
  assert.ok(cavLoop.zLevelMM + rCool < ph + 24, `cavity cooling loop exits top face: z=${cavLoop.zLevelMM}`);
});
