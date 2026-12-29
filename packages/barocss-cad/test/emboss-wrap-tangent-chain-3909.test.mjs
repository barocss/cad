import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  buildEmbossWrapChart,
  checkBrep,
  evaluateCadPart,
  exportStep,
  importStep,
  massPropertiesOf,
  outputOf,
  revolveProfile,
  surfaceEmbossOperation,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import { facesOf } from '../dist/brep/analytic-boolean.js';

function docOf(features) {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

function solidOf(snapshot, id) {
  const out = outputOf(snapshot, id);
  assert.ok(out && out.brep, `expected brep output ${id}`);
  return out;
}

function volumeOf(out) {
  return massPropertiesOf(out).volume;
}

function assertStrictValidAndTessellates(out, label) {
  const chk = checkBrep(out.brep, { strict: true });
  assert.equal(chk.valid, true, `${label}: strict checkBrep failed: ${chk.issues.join('; ')}`);
  assert.equal(out.brep.bodies.length, 1, `${label}: single solid body`);
  assert.equal(out.brep.shells.length, 1, `${label}: single shell`);
  assert.equal(out.brep.shells[0].closed, true, `${label}: closed watertight shell`);
  const mesh = tessellateBrep(out.brep);
  assert.ok(mesh.positions.length > 0 && mesh.indices.length > 0, `${label}: tessellates`);
  return mesh;
}

/** 90-degree partial cylindrical arc bar: outer R=25, inner R=15, theta in [0, pi/2], height=30. */
function partialArcBarFeatures(id = 'bar', rOut = 25, rIn = 15, height = 30) {
  return [
    {
      id: `${id}_sk`,
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [rIn, 0] },
        { kind: 'arc', start: [rOut, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'line', start: [0, rOut] },
        { kind: 'arc', start: [0, rIn], center: [0, 0], direction: 'cw' },
      ],
      sideTags: { outer: ['bot_rad', 'outer_arc', 'top_rad', 'inner_arc'] },
    },
    { id, kind: 'extrude', sketch: `${id}_sk`, height },
  ];
}

/** Rounded-corner L-bar with G1 tangent chain: planar1 (20mm) <-> 90-deg cyl fillet (R=12) <-> planar2 (20mm). */
function tangentChainBarFeatures(id = 'lbar', leg = 20, rOut = 12, thick = 6, height = 24) {
  const rIn = rOut - thick;
  // Outer path: (0, -leg) -> (0, 0) [planar1 along +Y, normal +X at x=rOut? Let's trace CCW cleanly!]
  // Center of 90-deg arc at (0, 0):
  // Outer arc from (rOut, 0) CCW to (0, rOut) -> tangent at (rOut,0) is +Y, tangent at (0,rOut) is -X!
  // So planar1 runs from (rOut, -leg) to (rOut, 0) [outward normal +X, G1 tangent to arc at (rOut, 0)]!
  // And planar2 runs from (0, rOut) to (-leg, rOut) [outward normal +Y, G1 tangent to arc at (0, rOut)]!
  return [
    {
      id: `${id}_sk`,
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [rIn, -leg] },
        { kind: 'line', start: [rOut, -leg] },
        { kind: 'arc', start: [rOut, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'line', start: [0, rOut] },
        { kind: 'line', start: [-leg, rOut] },
        { kind: 'line', start: [-leg, rIn] },
        { kind: 'arc', start: [0, rIn], center: [0, 0], direction: 'cw' },
        { kind: 'line', start: [rIn, 0] },
      ],
      sideTags: {
        outer: ['end1', 'plane1', 'arc_fillet', 'plane2', 'end2', 'in_plane2', 'in_arc', 'in_plane1'],
      },
    },
    { id, kind: 'extrude', sketch: `${id}_sk`, height },
  ];
}

function revolveConeFeatures(id = 'cone', rBot = 24, rTop = 12, height = 36) {
  return [
    {
      id: `${id}_sk`,
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [rBot, 0] },
        { kind: 'line', start: [rTop, height] },
        { kind: 'line', start: [0, height] },
      ],
    },
    { id, kind: 'revolve', sketch: `${id}_sk`, axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ];
}

test('#3909 [1]: 90-degree partial cylinder equidistant wrap emboss & deboss preserves exact arc length and strict B-Rep', () => {
  const rOut = 25, height = 30, w = 12, h = 8, dEmb = 2.0, dDeb = 1.5;
  const baseOut = solidOf(evaluateCadPart(docOf(partialArcBarFeatures('bar', rOut, 15, height))), 'bar');
  const baseVol = volumeOf(baseOut);
  const outerCylFace = baseOut.brep.faces.find(f => f.name?.includes('outer_arc'))?.name;
  assert.ok(outerCylFace, 'expected named outer_arc cylindrical face');

  const embSnap = evaluateCadPart(docOf([
    ...partialArcBarFeatures('bar', rOut, 15, height),
    { id: 'logo', kind: 'sketch', profile: 'rectangle', min: [-w / 2, -h / 2], max: [w / 2, h / 2] },
    {
      id: 'emb',
      kind: 'surface-emboss',
      target: 'bar',
      faces: [outerCylFace],
      sketch: 'logo',
      mode: 'emboss',
      depth: dEmb,
      projection: 'wrap',
    },
  ]));
  const embOut = solidOf(embSnap, 'emb');
  assertStrictValidAndTessellates(embOut, '90-deg partial cylinder wrap emboss');

  // Exact analytic annular sector volume for arc-length w=12 on R=25:
  // deltaTheta = w / R = 12 / 25 = 0.48 rad -> dV = 0.5 * ((R+d)^2 - R^2) * deltaTheta * h
  const deltaTheta = w / rOut;
  const expectedEmbDV = 0.5 * ((rOut + dEmb) ** 2 - rOut ** 2) * deltaTheta * h;
  const actualEmbDV = volumeOf(embOut) - baseVol;
  assert.ok(
    Math.abs(actualEmbDV - expectedEmbDV) / expectedEmbDV < 0.01,
    `expected exact arc-length emboss dV=${expectedEmbDV.toFixed(3)}, got ${actualEmbDV.toFixed(3)}`,
  );

  // Deboss on the same 90-degree partial cylinder
  const debSnap = evaluateCadPart(docOf([
    ...partialArcBarFeatures('bar', rOut, 15, height),
    { id: 'logo', kind: 'sketch', profile: 'rectangle', min: [-w / 2, -h / 2], max: [w / 2, h / 2] },
    {
      id: 'deb',
      kind: 'surface-emboss',
      target: 'bar',
      faces: [outerCylFace],
      sketch: 'logo',
      mode: 'deboss',
      depth: dDeb,
      projection: 'wrap',
    },
  ]));
  const debOut = solidOf(debSnap, 'deb');
  assertStrictValidAndTessellates(debOut, '90-deg partial cylinder wrap deboss');
  const expectedDebDV = -0.5 * (rOut ** 2 - (rOut - dDeb) ** 2) * deltaTheta * h;
  const actualDebDV = volumeOf(debOut) - baseVol;
  assert.ok(
    Math.abs(actualDebDV - expectedDebDV) / Math.abs(expectedDebDV) < 0.01,
    `expected exact arc-length deboss dV=${expectedDebDV.toFixed(3)}, got ${actualDebDV.toFixed(3)}`,
  );
});

test('#3909 [2]: conical frustum isometric unroll wrap emboss & deboss passes strict B-Rep', () => {
  const baseOut = solidOf(evaluateCadPart(docOf(revolveConeFeatures('cone', 24, 12, 36))), 'cone');
  const baseVol = volumeOf(baseOut);
  const coneFace = baseOut.brep.faces.find(f => f.analytic?.kind === 'cone')?.name;
  assert.ok(coneFace, 'expected analytic cone face');

  const embSnap = evaluateCadPart(docOf([
    ...revolveConeFeatures('cone', 24, 12, 36),
    { id: 'badge', kind: 'sketch', profile: 'rectangle', min: [-4, -3], max: [4, 3] },
    {
      id: 'coneEmb',
      kind: 'surface-emboss',
      target: 'cone',
      faces: [coneFace],
      sketch: 'badge',
      mode: 'emboss',
      depth: 1.5,
      projection: 'wrap',
      tangentChain: true,
    },
  ]));
  const embOut = solidOf(embSnap, 'coneEmb');
  assertStrictValidAndTessellates(embOut, 'cone wrap emboss');
  assert.ok(volumeOf(embOut) > baseVol + 50, `expected cone emboss volume > base+50, got delta ${(volumeOf(embOut) - baseVol).toFixed(2)}`);

  const debSnap = evaluateCadPart(docOf([
    ...revolveConeFeatures('cone', 24, 12, 36),
    { id: 'badge', kind: 'sketch', profile: 'rectangle', min: [-4, -3], max: [4, 3] },
    {
      id: 'coneDeb',
      kind: 'surface-emboss',
      target: 'cone',
      faces: [coneFace],
      sketch: 'badge',
      mode: 'deboss',
      depth: 1.2,
      projection: 'wrap',
      tangentChain: true,
    },
  ]));
  const debOut = solidOf(debSnap, 'coneDeb');
  assertStrictValidAndTessellates(debOut, 'cone wrap deboss');
  assert.ok(volumeOf(debOut) < baseVol - 35, `expected cone deboss volume < base-35, got delta ${(volumeOf(debOut) - baseVol).toFixed(2)}`);
});

test('#3909 [3]: G1 tangent face chain (planar <-> 90-deg cylinder <-> planar) wraps continuously across both seams into one strict manifold solid', () => {
  const rOut = 12, leg = 20, height = 24;
  const baseOut = solidOf(evaluateCadPart(docOf(tangentChainBarFeatures('lbar', leg, rOut, 6, height))), 'lbar');
  const baseVol = volumeOf(baseOut);
  const filletFace = baseOut.brep.faces.find(f => f.name?.includes('arc_fillet'))?.name;
  assert.ok(filletFace, 'expected arc_fillet cylindrical seed face');

  // 90-deg fillet arc length = 12 * pi/2 ~= 18.85 mm.
  // A 30 mm wide profile centered on the fillet spans ~5.58 mm onto plane1, full 18.85 mm across fillet, and ~5.58 mm onto plane2!
  const embSnap = evaluateCadPart(docOf([
    ...tangentChainBarFeatures('lbar', leg, rOut, 6, height),
    { id: 'stripe', kind: 'sketch', profile: 'rectangle', min: [-15, -3], max: [15, 3] },
    {
      id: 'chainEmb',
      kind: 'surface-emboss',
      target: 'lbar',
      faces: [filletFace],
      sketch: 'stripe',
      mode: 'emboss',
      depth: 1.5,
      projection: 'wrap',
      tangentChain: true,
    },
  ]));
  const embOut = solidOf(embSnap, 'chainEmb');
  assertStrictValidAndTessellates(embOut, 'G1 tangent face chain emboss');
  assert.equal(embOut.surfaceEmboss.tangentChainExpanded, true);
  assert.equal(embOut.surfaceEmboss.targetFaces.length, 3);
  assert.ok(embOut.surfaceEmboss.embossedFaces.length >= 3, 'embossed caps span all 3 tangent-chain faces');
  // Analytic dV: two planar wings (2 * 5.575 * 6 * 1.5 = 100.35) + cylindrical arc (0.5 * (13.5^2 - 12^2) * (pi/2) * 6 = 180.25) ~= 280.6 mm^3
  const actualDV = volumeOf(embOut) - baseVol;
  assert.ok(Math.abs(actualDV - 280.6) < 6, `expected tangent-chain emboss dV ~= 280.6, got ${actualDV.toFixed(2)}`);

  // Deboss across the exact same G1 tangent chain
  const debSnap = evaluateCadPart(docOf([
    ...tangentChainBarFeatures('lbar', leg, rOut, 6, height),
    { id: 'stripe', kind: 'sketch', profile: 'rectangle', min: [-15, -3], max: [15, 3] },
    {
      id: 'chainDeb',
      kind: 'surface-emboss',
      target: 'lbar',
      faces: [filletFace],
      sketch: 'stripe',
      mode: 'deboss',
      depth: 1.2,
      projection: 'wrap',
      tangentChain: true,
    },
  ]));
  const debOut = solidOf(debSnap, 'chainDeb');
  assertStrictValidAndTessellates(debOut, 'G1 tangent face chain deboss');
  assert.ok(volumeOf(debOut) < baseVol - 180);

  // Planar seed face (`plane1`) with tangentChain: true also discovers the exact same 3-face G1 chain and wraps across seam!
  const plane1Face = baseOut.brep.faces.find(f => f.name?.includes('plane1') && !f.name?.includes('in_plane1'))?.name;
  assert.ok(plane1Face, 'expected planar seed face plane1');
  const fromPlaneSnap = evaluateCadPart(docOf([
    ...tangentChainBarFeatures('lbar', leg, rOut, 6, height),
    { id: 'bridge', kind: 'sketch', profile: 'rectangle', min: [-6, -3], max: [6, 3] },
    {
      id: 'fromPlaneEmb',
      kind: 'surface-emboss',
      target: 'lbar',
      faces: [plane1Face],
      sketch: 'bridge',
      mode: 'emboss',
      depth: 1.5,
      projection: 'wrap',
      tangentChain: true,
      offsetX: 10,
    },
  ]));
  const fromPlaneOut = solidOf(fromPlaneSnap, 'fromPlaneEmb');
  assertStrictValidAndTessellates(fromPlaneOut, 'G1 tangent chain seeded from planar face');
  assert.equal(fromPlaneOut.surfaceEmboss.tangentChainExpanded, true);
  assert.equal(fromPlaneOut.surfaceEmboss.targetFaces.length, 3);
  assert.ok(volumeOf(fromPlaneOut) > baseVol + 95);

  // Deterministic unique target-face inference when `faces` is omitted matches explicit face selection identically!
  const r25 = 25;
  const s = Math.SQRT1_2;
  const inferredSnap = evaluateCadPart(docOf([
    ...partialArcBarFeatures('bar', r25, 15, 30),
    {
      id: 'inferred_sk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-5, -3],
      max: [5, 3],
      plane: { origin: [35 * s, 35 * s, 15], normal: [s, s, 0], xAxis: [-s, s, 0] },
    },
    {
      id: 'inferredEmb',
      kind: 'surface-emboss',
      target: 'bar',
      sketch: 'inferred_sk',
      mode: 'emboss',
      depth: 1.5,
      projection: 'wrap',
    },
  ]));
  const inferredOut = solidOf(inferredSnap, 'inferredEmb');
  assertStrictValidAndTessellates(inferredOut, 'inferred target face wrap emboss');
  assert.equal(inferredOut.surfaceEmboss.inferredTargetFace, true);
  const explicitSnap = evaluateCadPart(docOf([
    ...partialArcBarFeatures('bar', r25, 15, 30),
    {
      id: 'explicit_sk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-5, -3],
      max: [5, 3],
      plane: { origin: [35 * s, 35 * s, 15], normal: [s, s, 0], xAxis: [-s, s, 0] },
    },
    {
      id: 'explicitEmb',
      kind: 'surface-emboss',
      target: 'bar',
      faces: inferredOut.surfaceEmboss.targetFaces,
      sketch: 'explicit_sk',
      mode: 'emboss',
      depth: 1.5,
      projection: 'wrap',
    },
  ]));
  assert.ok(
    Math.abs(volumeOf(inferredOut) - volumeOf(solidOf(explicitSnap, 'explicitEmb'))) < 1e-6,
    'inferred and explicit target-face wrap paths produce identical volume',
  );
});

test('#3909 [4]: true trimmed boundary & inner-hole containment (avoid hole PASS; cross/engulf hole & out-of-bounds atomic refusal with profile ID)', () => {
  // Cylindrical wall R=24, Z in [0, 40], with a radial R=5 circular through-hole centered at (0, +24, 20) (center of +Y half-cylinder face!)
  const perforatedCyl = () => [
    { id: 'c_sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 24 },
    { id: 'cyl', kind: 'extrude', sketch: 'c_sk', height: 40 },
    {
      id: 'h_sk',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 20],
      radius: 5,
      plane: { origin: [0, 30, 0], normal: [0, 1, 0], xAxis: [-1, 0, 0] },
    },
    { id: 'pin', kind: 'extrude', sketch: 'h_sk', height: -30 },
    { id: 'body', kind: 'difference', target: 'cyl', tool: 'pin' },
  ];

  const baseSnap = evaluateCadPart(docOf(perforatedCyl()));
  const baseOut = solidOf(baseSnap, 'body');
  // Pick the cylindrical outer face that contains the hole at (+24, 0, 20)
  const holedCylFace = baseOut.brep.faces.find(f => f.analytic?.kind === 'cylinder' && f.analytic.outward === 1 && f.loops.length >= 2)?.name;
  assert.ok(holedCylFace, 'expected outer cylindrical face with inner hole loop');

  // 4a. Profile placed cleanly above the hole via offsetY=12 -> PASS strict B-Rep!
  const clearSnap = evaluateCadPart(docOf([
    ...perforatedCyl(),
    { id: 'badge_clear', kind: 'sketch', profile: 'rectangle', min: [-3, -2.5], max: [3, 2.5] },
    {
      id: 'embClear',
      kind: 'surface-emboss',
      target: 'body',
      faces: [holedCylFace],
      sketch: 'badge_clear',
      mode: 'emboss',
      depth: 1.5,
      projection: 'wrap',
      offsetY: 12,
    },
  ]));
  assertStrictValidAndTessellates(solidOf(clearSnap, 'embClear'), 'perforated cylinder wrap avoiding hole');

  // 4b. Profile crossing the hole edge -> atomic EMBOSS_WRAP_HOLE_COLLISION naming profile ID!
  assert.throws(
    () => evaluateCadPart(docOf([
      ...perforatedCyl(),
      { id: 'badge_cross', kind: 'sketch', profile: 'rectangle', min: [-3, -2.5], max: [3, 2.5] },
      {
        id: 'embCross',
        kind: 'surface-emboss',
        target: 'body',
        faces: [holedCylFace],
        sketch: 'badge_cross',
        mode: 'emboss',
        depth: 1.5,
        projection: 'wrap',
        offsetY: 4,
      },
    ])),
    (err) => err && /EMBOSS_WRAP_HOLE_COLLISION/.test(err.message) && /badge_cross/.test(err.message),
  );

  // 4c. Large profile completely engulfing the R=5 hole -> atomic EMBOSS_WRAP_HOLE_COLLISION!
  assert.throws(
    () => evaluateCadPart(docOf([
      ...perforatedCyl(),
      { id: 'badge_engulf', kind: 'sketch', profile: 'rectangle', min: [-8, -8], max: [8, 8] },
      {
        id: 'embEngulf',
        kind: 'surface-emboss',
        target: 'body',
        faces: [holedCylFace],
        sketch: 'badge_engulf',
        mode: 'emboss',
        depth: 1.5,
        projection: 'wrap',
      },
    ])),
    (err) => err && /EMBOSS_WRAP_HOLE_COLLISION/.test(err.message) && /badge_engulf/.test(err.message),
  );

  // 4d. Profile exiting the top trimmed boundary (Z=40) -> atomic EMBOSS_WRAP_OUT_OF_BOUNDS naming profile ID!
  assert.throws(
    () => evaluateCadPart(docOf([
      ...perforatedCyl(),
      { id: 'badge_oob', kind: 'sketch', profile: 'rectangle', min: [-3, -2.5], max: [3, 2.5] },
      {
        id: 'embOob',
        kind: 'surface-emboss',
        target: 'body',
        faces: [holedCylFace],
        sketch: 'badge_oob',
        mode: 'emboss',
        depth: 1.5,
        projection: 'wrap',
        offsetY: 20,
      },
    ])),
    (err) => err && /EMBOSS_WRAP_OUT_OF_BOUNDS/.test(err.message) && /badge_oob/.test(err.message),
  );
});

test('#3909 [5]: 2D placement (offsetX, offsetY, rotationDeg) determinism & upfront non-finite refusals', () => {
  const baseOut = solidOf(evaluateCadPart(docOf(partialArcBarFeatures('bar', 25, 15, 30))), 'bar');
  const outerCylFace = baseOut.brep.faces.find(f => f.name?.includes('outer_arc'))?.name;
  assert.ok(outerCylFace);

  const runPlaced = (opts) => solidOf(evaluateCadPart(docOf([
    ...partialArcBarFeatures('bar', 25, 15, 30),
    { id: 'tag', kind: 'sketch', profile: 'rectangle', min: [-4, -2], max: [4, 2] },
    {
      id: 'emb',
      kind: 'surface-emboss',
      target: 'bar',
      faces: [outerCylFace],
      sketch: 'tag',
      mode: 'emboss',
      depth: 1.5,
      projection: 'wrap',
      ...opts,
    },
  ])), 'emb');

  const unplaced = runPlaced({});
  const placed1 = runPlaced({ offsetX: 5, offsetY: -4, rotation: 30 });
  const placed2 = runPlaced({ offsetX: 5, offsetY: -4, rotation: 30 });
  assertStrictValidAndTessellates(placed1, 'placed rotated partial cylinder emboss');

  const c0 = massPropertiesOf(unplaced).centroid;
  const c1 = massPropertiesOf(placed1).centroid;
  const c2 = massPropertiesOf(placed2).centroid;
  assert.ok(Math.hypot(c1[0] - c0[0], c1[1] - c0[1], c1[2] - c0[2]) > 0.01, 'offsetX/offsetY/rotation moves embossed geometry');
  assert.ok(Math.hypot(c1[0] - c2[0], c1[1] - c2[1], c1[2] - c2[2]) < 1e-10, 'replay produces bit-deterministic centroid');

  for (const bad of [{ offsetX: Number.NaN }, { offsetY: Infinity }, { rotation: -Infinity }]) {
    assert.throws(
      () => runPlaced(bad),
      (err) => err && /EMBOSS_WRAP_INVALID_INPUT/.test(err.message),
    );
  }

  // O(1) modular periodic wrap on a closed 360-deg cylinder: large finite offsetX = 1e12 finishes instantly without hanging!
  const cylBase = solidOf(evaluateCadPart(docOf([
    { id: 'c_sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'cyl', kind: 'extrude', sketch: 'c_sk', height: 30 },
  ])), 'cyl');
  const cylSide = cylBase.brep.faces.find(f => f.analytic?.kind === 'cylinder')?.name;
  assert.ok(cylSide);
  const tStart = performance.now();
  const hugeOffsetSnap = evaluateCadPart(docOf([
    { id: 'c_sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'cyl', kind: 'extrude', sketch: 'c_sk', height: 30 },
    { id: 'tag', kind: 'sketch', profile: 'rectangle', min: [-3, -2], max: [3, 2] },
    {
      id: 'hugeEmb',
      kind: 'surface-emboss',
      target: 'cyl',
      faces: [cylSide],
      sketch: 'tag',
      mode: 'emboss',
      depth: 1.5,
      projection: 'wrap',
      tangentChain: true,
      offsetX: 1e12,
    },
  ]));
  const elapsedMs = performance.now() - tStart;
  assert.ok(elapsedMs < 2000, `expected O(1) periodic wrap with offsetX=1e12, took ${elapsedMs.toFixed(1)}ms`);
  assertStrictValidAndTessellates(solidOf(hugeOffsetSnap, 'hugeEmb'), 'closed 360-deg cylinder with offsetX=1e12');

  // Direct surfaceEmbossOperation refuses non-identity placement when projection !== 'wrap' (no silent no-op!)
  const rectCurve = {
    kind: 'curve',
    id: 'r0',
    degree: 1,
    knots: [0, 0, 1, 2, 3, 4, 4],
    controlPoints: [[-2, -2, 0], [2, -2, 0], [2, 2, 0], [-2, 2, 0], [-2, -2, 0]],
    weights: [1, 1, 1, 1, 1],
  };
  assert.throws(
    () => surfaceEmbossOperation({
      brep: cylBase.brep,
      faces: [cylSide],
      rings: [{ curve: rectCurve, role: 'outer', inwardPointAt: () => [0, 0, 0] }],
      mode: 'emboss',
      depth: 1,
      projection: 'along-direction',
      direction: [0, -1, 0],
      offsetX: 5,
    }),
    (err) => err && /EMBOSS_WRAP_INVALID_INPUT/.test(err.message),
  );
});

test('#3992 [6]: Reversed-sense planar wrap normal, wide-angle cone |dPsi|>=90° (dRho<=0), and 2-half 360° cone opposite-seam hole validation', () => {
  // 1. Real reversed-sense planar face from mirror (box.side0 has face.sense === 'reversed')
  const mirrorFeatures = [
    { id: 'bsk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'box', kind: 'extrude', sketch: 'bsk', height: 20 },
    { id: 'mir', kind: 'mirror', target: 'box', plane: 'yz' },
  ];
  const mirOut = solidOf(evaluateCadPart(docOf(mirrorFeatures)), 'mir');
  const revFace = mirOut.brep.faces.find(f => f.analytic?.kind === 'plane' && f.sense === 'reversed');
  assert.ok(revFace && revFace.name, 'expected a real face.sense === "reversed" planar face on mirrored box');
  const revBoxVol = volumeOf(mirOut);

  const revEmbSnap = evaluateCadPart(docOf([
    ...mirrorFeatures,
    { id: 'rtag', kind: 'sketch', profile: 'rectangle', min: [-5, -4], max: [5, 4] },
    { id: 'revEmb', kind: 'surface-emboss', target: 'mir', faces: [revFace.name], sketch: 'rtag', mode: 'emboss', depth: 2.0, projection: 'wrap' },
  ]));
  const revEmbOut = solidOf(revEmbSnap, 'revEmb');
  assertStrictValidAndTessellates(revEmbOut, 'emboss wrap on reversed-sense planar face');
  assert.ok(Math.abs((volumeOf(revEmbOut) - revBoxVol) - 160) < 0.5, `expected +160 mm³ emboss on reversed-sense plane, got ${(volumeOf(revEmbOut) - revBoxVol).toFixed(3)}`);

  const revDebSnap = evaluateCadPart(docOf([
    ...mirrorFeatures,
    { id: 'rtag', kind: 'sketch', profile: 'rectangle', min: [-5, -4], max: [5, 4] },
    { id: 'revDeb', kind: 'surface-emboss', target: 'mir', faces: [revFace.name], sketch: 'rtag', mode: 'deboss', depth: 2.0, projection: 'wrap' },
  ]));
  const revDebOut = solidOf(revDebSnap, 'revDeb');
  assertStrictValidAndTessellates(revDebOut, 'deboss wrap on reversed-sense planar face');
  assert.ok(Math.abs((revBoxVol - volumeOf(revDebOut)) - 160) < 0.5, `expected -160 mm³ deboss on reversed-sense plane, got ${(revBoxVol - volumeOf(revDebOut)).toFixed(3)}`);

  // 2. Wide-angle 45° cone (rBot=36, rTop=12, height=24 -> sinA = sqrt(2)/2, 2*pi*sinA = 254.56° > 180°)
  //    Wrap a profile at |dPsi| > 90° (dRho < 0, |theta - theta0| ~ 135°)!
  const wideConeSnap = evaluateCadPart(docOf(revolveConeFeatures('wcone', 36, 12, 24)));
  const wideConeOut = solidOf(wideConeSnap, 'wcone');
  const wideConeFace = wideConeOut.brep.faces.find(f => f.analytic?.kind === 'cone')?.name;
  assert.ok(wideConeFace);
  // Compute exact chart (s, v) for |dPsi| = 100° > 90° (where dRho = rho * cos(100°) < 0!)
  // rho0 = 0.5 * (12 + 36) / sin(45°) = 33.941 mm; at dPsi = 100°: s = 33.941 * sin(100°) = 33.42, v = -33.941*(1 - cos(100°)) => v = -39.83 (or vSign=-1 => +39.83)
  const rho0Wide = 24 * Math.SQRT2;
  const targetDPsi = (100 * Math.PI) / 180;
  // Probe chart to check vSign sign cleanly
  const wideChartRes = buildEmbossWrapChart(
    wideConeOut.brep,
    wideConeOut.brep.faces.map((f, i) => f.analytic?.kind === 'cone' ? i : -1).filter(i => i >= 0),
    facesOf(wideConeOut.brep, 0, 1e-5),
  );
  assert.equal(wideChartRes.ok, true);
  // Check both v signs for dRho = rho0 * cos(100°) < 0 — one corresponds to +vSign, one to -vSign!
  const sTest = rho0Wide * Math.sin(targetDPsi);
  const vCandPos = rho0Wide * Math.cos(targetDPsi) - rho0Wide;
  const vCandNeg = -(rho0Wide * Math.cos(targetDPsi) - rho0Wide);
  const hitPos = wideChartRes.chart.evaluate(sTest, vCandPos);
  const hitNeg = wideChartRes.chart.evaluate(sTest, vCandNeg);
  const hitWide = hitPos ?? hitNeg;
  const vWide = hitPos ? vCandPos : vCandNeg;
  assert.ok(hitWide, '45° wide-angle cone chart MUST evaluate points with |dPsi| = 100° (dRho < 0)');
  // Full end-to-end emboss wrap centered at (sTest, vWide) in the dRho < 0 zone!
  const wideEmbSnap = evaluateCadPart(docOf([
    ...revolveConeFeatures('wcone', 36, 12, 24),
    { id: 'wtag', kind: 'sketch', profile: 'rectangle', min: [-2, -2], max: [2, 2] },
    {
      id: 'wemb',
      kind: 'surface-emboss',
      target: 'wcone',
      faces: [wideConeFace],
      sketch: 'wtag',
      mode: 'emboss',
      depth: 1.0,
      projection: 'wrap',
      tangentChain: true,
      offsetX: sTest,
      offsetY: vWide,
    },
  ]));
  const wideEmbOut = solidOf(wideEmbSnap, 'wemb');
  assertStrictValidAndTessellates(wideEmbOut, '45-deg wide-angle cone emboss at |dPsi|=100 deg (dRho<0)');

  // 3. 2-half 360° cone (rBot=24, rTop=12, height=36) with inner hole on face1 near opposite seam (theta ≈ 2π - 0.1725)
  //    Wrapping a 12x12 mm profile at offsetX=+35 crossing the opposite seam MUST fail with EMBOSS_WRAP_HOLE_COLLISION!
  const coneBaseFeatures = revolveConeFeatures('hcone', 24, 12, 36);
  const baseConeOut = solidOf(evaluateCadPart(docOf(coneBaseFeatures)), 'hcone');
  const baseConeFaceIdxs = baseConeOut.brep.faces.map((f, i) => f.analytic?.kind === 'cone' ? i : -1).filter(i => i >= 0);
  assert.ok(baseConeFaceIdxs.length >= 2, 'expected 2-half 360-deg cone faces');
  // Choose seed face0; evaluate (s=+35, v=0) which crosses the opposite seam into face1!
  const baseConeChart = buildEmbossWrapChart(baseConeOut.brep, baseConeFaceIdxs, facesOf(baseConeOut.brep, 0, 1e-5)).chart;
  const oppSeamHit = baseConeChart.evaluate(35, 0);
  assert.ok(oppSeamHit && oppSeamHit.stripIndex === 1, 'expected (s=+35, v=0) to cross opposite meridian seam onto second cone half');
  const holeOrigin = oppSeamHit.point;
  const thetaHole = Math.atan2(holeOrigin[1], holeOrigin[0]);
  const nHole = [Math.cos(thetaHole), Math.sin(thetaHole), 0];
  const xHole = [-Math.sin(thetaHole), Math.cos(thetaHole), 0];
  const coneWithHoleFeatures = [
    ...coneBaseFeatures,
    {
      id: 'sk_chole',
      kind: 'sketch',
      plane: { origin: holeOrigin, normal: nHole, xAxis: xHole },
      profile: 'circle',
      center: [0, 0],
      radius: 2.0,
    },
    { id: 'chole_cyl', kind: 'extrude', sketch: 'sk_chole', from: -10, height: 20 },
    { id: 'hcone_cut', kind: 'difference', target: 'hcone', tool: 'chole_cyl' },
  ];
  const coneHoleSnap = evaluateCadPart(docOf(coneWithHoleFeatures));
  const coneHoleOut = solidOf(coneHoleSnap, 'hcone_cut');
  const coneFaces = coneHoleOut.brep.faces.filter(f => f.analytic?.kind === 'cone');
  assert.ok(coneFaces.length >= 2, 'expected 2-half 360-deg cone faces');
  const seedConeFace = coneFaces.find(f => !f.loops || f.loops.length === 1)?.name ?? coneFaces[0].name;
  assert.ok(seedConeFace);

  // Profile at offsetX=+35 (12x12 mm) crosses the opposite seam and engulfs the R=2 hole on face1 -> MUST refuse!
  assert.throws(
    () => evaluateCadPart(docOf([
      ...coneWithHoleFeatures,
      { id: 'sk_engulf', kind: 'sketch', profile: 'rectangle', min: [-6, -6], max: [6, 6] },
      {
        id: 'engulf_emb',
        kind: 'surface-emboss',
        target: 'hcone_cut',
        faces: [seedConeFace],
        sketch: 'sk_engulf',
        mode: 'emboss',
        depth: 1.0,
        projection: 'wrap',
        tangentChain: true,
        offsetX: 35,
      },
    ])),
    (err) => err && /EMBOSS_WRAP_HOLE_COLLISION/.test(err.message),
    'profile crossing opposite seam of 2-half 360-deg cone and engulfing hole on face1 MUST throw EMBOSS_WRAP_HOLE_COLLISION',
  );
});

test('#5126: STEP round-trip recovers analytic cone/cylinder descriptors and supports surfaceEmbossOperation wrap (including stripped-analytic fallback & tilted cone)', () => {
  const cone = revolveProfile({
    id: 'cn',
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
    profile: [
      { kind: 'line', start: [8, 0] },
      { kind: 'line', start: [24, 0] },
      { kind: 'line', start: [14, 40] },
      { kind: 'line', start: [8, 40] },
    ],
  });

  const ring = {
    id: 'r0',
    role: 'outer',
    curve: {
      kind: 'curve',
      id: 'r0',
      degree: 1,
      controlPoints: [[-4, -4, 0], [4, -4, 0], [4, 4, 0], [-4, 4, 0], [-4, -4, 0]],
      knots: [0, 0, 0.25, 0.5, 0.75, 1, 1],
      weights: [1, 1, 1, 1, 1],
    },
    inwardPointAt: () => [0, 0, 0],
  };

  // 1. Direct authored cone wrap emboss baseline
  const directRes = surfaceEmbossOperation({
    id: 'direct_wrap',
    brep: cone,
    faces: ['cn.side1#1', 'cn.side1#2'],
    rings: [ring],
    mode: 'emboss',
    depth: 1.2,
    projection: 'wrap',
  });
  assert.equal(checkBrep(directRes.brep, { strict: true }).valid, true);
  const directVol = brepMassProperties(directRes.brep, 1).volume;

  // 2. STEP export -> import round-trip recovers exact analytic descriptors
  const reimported = importStep(exportStep(cone));
  assert.equal(checkBrep(reimported, { strict: true }).valid, true, JSON.stringify(checkBrep(reimported, { strict: true }).issues));
  const reimportedConeFaces = reimported.faces.filter(f => f.analytic?.kind === 'cone');
  assert.equal(reimportedConeFaces.length, 2, 'STEP round-trip must recover both conical analytic descriptors');
  const reimportedCylFaces = reimported.faces.filter(f => f.analytic?.kind === 'cylinder');
  assert.equal(reimportedCylFaces.length, 2, 'STEP round-trip must recover both cylindrical inner-bore analytic descriptors');

  const stepRes = surfaceEmbossOperation({
    id: 'step_wrap',
    brep: reimported,
    faces: ['cn.side1#1', 'cn.side1#2'],
    rings: [ring],
    mode: 'emboss',
    depth: 1.2,
    projection: 'wrap',
  });
  assert.equal(checkBrep(stepRes.brep, { strict: true }).valid, true, JSON.stringify(checkBrep(stepRes.brep, { strict: true }).issues));
  assert.equal(stepRes.brep.faces.length, directRes.brep.faces.length, 'STEP wrap face count must match direct authored cone');
  const stepVol = brepMassProperties(stepRes.brep, 1).volume;
  assert.ok(Math.abs(stepVol - directVol) / directVol < 1e-4, `STEP wrap volume (${stepVol}) must match direct (${directVol})`);

  // 3. Fallback path in emboss-wrap.ts when face.analytic is explicitly stripped (external NURBS cone)
  const stripped = {
    ...reimported,
    faces: reimported.faces.map(f => {
      const { analytic: _an, ...rest } = f;
      void _an;
      return rest;
    }),
  };
  const fallbackRes = surfaceEmbossOperation({
    id: 'stripped_wrap',
    brep: stripped,
    faces: ['cn.side1#1', 'cn.side1#2'],
    rings: [ring],
    mode: 'emboss',
    depth: 1.2,
    projection: 'wrap',
  });
  assert.equal(checkBrep(fallbackRes.brep, { strict: true }).valid, true, JSON.stringify(checkBrep(fallbackRes.brep, { strict: true }).issues));
  const fallbackVol = brepMassProperties(fallbackRes.brep, 1).volume;
  assert.ok(Math.abs(fallbackVol - directVol) / directVol < 1e-3, `fallback wrap volume (${fallbackVol}) must match direct (${directVol})`);

  // 4. Tilted / off-origin cone STEP round-trip + wrap emboss (Pillar 2 affine frame invariance)
  const cosT = 0.6, sinT = 0.8;
  const tiltedCone = transformBrep(cone, {
    matrix: [cosT, 0, sinT, 0, 1, 0, -sinT, 0, cosT],
    offset: [35, -20, 15],
  });
  const tiltedReimported = importStep(exportStep(tiltedCone));
  assert.equal(checkBrep(tiltedReimported, { strict: true }).valid, true);
  assert.equal(tiltedReimported.faces.filter(f => f.analytic?.kind === 'cone').length, 2);
  const tiltedWrap = surfaceEmbossOperation({
    id: 'tilted_step_wrap',
    brep: tiltedReimported,
    faces: ['cn.side1#1', 'cn.side1#2'],
    rings: [ring],
    mode: 'emboss',
    depth: 1.2,
    projection: 'wrap',
  });
  assert.equal(checkBrep(tiltedWrap.brep, { strict: true }).valid, true, JSON.stringify(checkBrep(tiltedWrap.brep, { strict: true }).issues));
  assert.ok(Math.abs(brepMassProperties(tiltedWrap.brep, 1).volume - directVol) / directVol < 1e-4);
});

test('#5409: facing 3D offset sketchPlane aligns along-direction and wrap modes identically on cylinder & cone (no vOriginDot double offset)', () => {
  // Exact #5409 cylinder reproduction: R=20, H=35, front plane at Y=-25 with origin Z=0, rectangle Z in [10, 22]
  const baseFeatures = [
    { id: 'c_sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'cyl', kind: 'extrude', sketch: 'c_sk', height: 35 },
    {
      id: 'front_sk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-6, 10],
      max: [6, 22],
      plane: { origin: [0, -25, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
  ];
  const baseOut = solidOf(evaluateCadPart(docOf(baseFeatures)), 'cyl');
  const baseVol = volumeOf(baseOut);
  const frontCylFace = baseOut.brep.faces.find(f => f.name === 'cyl.side0#2')?.name ?? 'cyl.side0#2';

  const alongOut = solidOf(evaluateCadPart(docOf([
    ...baseFeatures,
    { id: 'emb_along', kind: 'surface-emboss', target: 'cyl', faces: [frontCylFace], sketch: 'front_sk', mode: 'deboss', depth: 2, projection: 'along-direction' },
  ])), 'emb_along');
  const wrapOut = solidOf(evaluateCadPart(docOf([
    ...baseFeatures,
    { id: 'emb_wrap', kind: 'surface-emboss', target: 'cyl', faces: [frontCylFace], sketch: 'front_sk', mode: 'deboss', depth: 2, projection: 'wrap', tangentChain: true },
  ])), 'emb_wrap');

  assertStrictValidAndTessellates(alongOut, '#5409 along-direction deboss');
  assertStrictValidAndTessellates(wrapOut, '#5409 wrap deboss');
  const alongDV = baseVol - volumeOf(alongOut);
  const wrapDV = baseVol - volumeOf(wrapOut);
  // Exact arc-length deboss volume for w=12, h=12, R=20, depth=2: 0.5*(20^2 - 18^2)*(12/20)*12 = 273.6 mm³
  assert.ok(Math.abs(wrapDV - 273.6) < 2.0, `expected wrap deboss dV≈273.6 mm³, got ${wrapDV.toFixed(2)}`);
  assert.ok(Math.abs(alongDV - wrapDV) < 10.0, `along-direction dV (${alongDV.toFixed(2)}) and wrap dV (${wrapDV.toFixed(2)}) should match closely`);

  // Verify the embossed pocket sits at Z in [10, 22] (NOT double-offset to [27.5, 39.5])
  const wrapZs = wrapOut.brep.vertices
    .filter(v => Math.abs(v.point[1]) > 15 && v.point[2] > 1 && v.point[2] < 34)
    .map(v => v.point[2]);
  assert.ok(wrapZs.length >= 4, 'expected pocket vertices on front cylinder wall');
  assert.ok(Math.abs(Math.min(...wrapZs) - 10) < 0.05, `expected pocket min Z=10, got ${Math.min(...wrapZs)}`);
  assert.ok(Math.abs(Math.max(...wrapZs) - 22) < 0.05, `expected pocket max Z=22, got ${Math.max(...wrapZs)}`);

  // Conical frustum (revolved around Y axis, Y in [0, 36]) with facing 3D sketchPlane at origin Y=0 and profile v in [12, 22]
  const coneFeatures = [
    ...revolveConeFeatures('cone5409', 24, 12, 36),
    {
      id: 'cone_sk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-4, 12],
      max: [4, 22],
      plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
  ];
  const coneBase = solidOf(evaluateCadPart(docOf(coneFeatures)), 'cone5409');
  const coneFace = coneBase.brep.faces.find(f => f.analytic?.kind === 'cone')?.name;
  assert.ok(coneFace);
  const coneWrapOut = solidOf(evaluateCadPart(docOf([
    ...coneFeatures,
    { id: 'cone_wrap', kind: 'surface-emboss', target: 'cone5409', faces: [coneFace], sketch: 'cone_sk', mode: 'emboss', depth: 1.5, projection: 'wrap', tangentChain: true },
  ])), 'cone_wrap');
  assertStrictValidAndTessellates(coneWrapOut, '#5409 cone facing-plane wrap emboss');
  assert.ok(volumeOf(coneWrapOut) > volumeOf(coneBase) + 80);
});

test('#6023: full 2-half 360-deg cylinder & cone wrap anchors s=0 at sketchPlane.origin azimuth (-Y, +Y, +X seam) matching along-direction', () => {
  const cylBase = [
    { id: 'c_sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 22 },
    { id: 'cyl', kind: 'extrude', sketch: 'c_sk', height: 40 },
  ];
  const baseOut = solidOf(evaluateCadPart(docOf(cylBase)), 'cyl');
  const baseVol = volumeOf(baseOut);
  const allCylFaces = baseOut.brep.faces.filter(f => f.analytic?.kind === 'cylinder').map(f => f.name);
  assert.equal(allCylFaces.length, 2, 'full cylinder must have 2 half-cylinder faces');

  // Case 1: -Y facing sketch with base face name 'cyl.side0' (expands to [#1 (+Y), #2 (-Y)]) must wrap onto -Y front, NOT +Y back!
  const negYOut = solidOf(evaluateCadPart(docOf([
    ...cylBase,
    { id: 'sk_ny', kind: 'sketch', profile: 'rectangle', min: [-6, -4], max: [6, 4], plane: { origin: [0, -25, 20], normal: [0, -1, 0], xAxis: [1, 0, 0] } },
    { id: 'emb_ny', kind: 'surface-emboss', target: 'cyl', faces: ['cyl.side0'], sketch: 'sk_ny', mode: 'emboss', depth: 1.5, projection: 'wrap' },
  ])), 'emb_ny');
  assertStrictValidAndTessellates(negYOut, '#6023 -Y wrap');
  const nyVerts = negYOut.brep.vertices.filter(v => Math.hypot(v.point[0], v.point[1]) > 22.8);
  assert.ok(nyVerts.length >= 4, 'expected raised emboss vertices on -Y wall');
  assert.ok(nyVerts.every(v => v.point[1] < -15), `expected all raised vertices on -Y (y < -15), got y in [${Math.min(...nyVerts.map(v => v.point[1])).toFixed(2)}, ${Math.max(...nyVerts.map(v => v.point[1])).toFixed(2)}]`);
  // Exact arc-length emboss volume for w=12, h=8, R=22, depth=1.5: 0.5*(23.5^2 - 22^2)*(12/22)*8 = 148.91 mm³
  const expVol = 0.5 * (23.5 * 23.5 - 22 * 22) * (12 / 22) * 8;
  assert.ok(Math.abs((volumeOf(negYOut) - baseVol) - expVol) < 1.5, `expected dV≈${expVol.toFixed(2)}, got ${(volumeOf(negYOut) - baseVol).toFixed(2)}`);

  // Case 2: +Y facing sketch wraps onto +Y wall
  const posYOut = solidOf(evaluateCadPart(docOf([
    ...cylBase,
    { id: 'sk_py', kind: 'sketch', profile: 'rectangle', min: [-6, -4], max: [6, 4], plane: { origin: [0, 25, 20], normal: [0, 1, 0], xAxis: [-1, 0, 0] } },
    { id: 'emb_py', kind: 'surface-emboss', target: 'cyl', faces: ['cyl.side0'], sketch: 'sk_py', mode: 'emboss', depth: 1.5, projection: 'wrap' },
  ])), 'emb_py');
  assertStrictValidAndTessellates(posYOut, '#6023 +Y wrap');
  const pyVerts = posYOut.brep.vertices.filter(v => Math.hypot(v.point[0], v.point[1]) > 22.8);
  assert.ok(pyVerts.length >= 4 && pyVerts.every(v => v.point[1] > 15), 'expected all raised vertices on +Y wall');

  // Case 3: +X seam-crossing sketch wraps centered across the seam on +X wall
  const posXOut = solidOf(evaluateCadPart(docOf([
    ...cylBase,
    { id: 'sk_px', kind: 'sketch', profile: 'rectangle', min: [-6, -4], max: [6, 4], plane: { origin: [25, 0, 20], normal: [1, 0, 0], xAxis: [0, 1, 0] } },
    { id: 'emb_px', kind: 'surface-emboss', target: 'cyl', faces: ['cyl.side0'], sketch: 'sk_px', mode: 'emboss', depth: 1.5, projection: 'wrap' },
  ])), 'emb_px');
  assertStrictValidAndTessellates(posXOut, '#6023 +X seam-crossing wrap');
  const pxVerts = posXOut.brep.vertices.filter(v => Math.hypot(v.point[0], v.point[1]) > 22.8);
  assert.ok(pxVerts.length >= 4 && pxVerts.every(v => v.point[0] > 15), 'expected all raised vertices on +X seam wall');

  // Case 4: 2-half 360-deg cone with sketch facing the -Z (second) half wraps onto -Z half
  const coneBaseFeats = revolveConeFeatures('cone6023', 24, 12, 36);
  const coneBaseOut = solidOf(evaluateCadPart(docOf(coneBaseFeats)), 'cone6023');
  const coneFaces = coneBaseOut.brep.faces.filter(f => f.analytic?.kind === 'cone').map(f => f.name);
  assert.equal(coneFaces.length, 2, 'revolved cone must have 2 half-cone faces');
  const coneNegZ = solidOf(evaluateCadPart(docOf([
    ...coneBaseFeats,
    { id: 'c_sk_nz', kind: 'sketch', profile: 'rectangle', min: [-3, 12], max: [3, 22], plane: { origin: [0, 0, -30], normal: [0, 0, -1], xAxis: [-1, 0, 0] } },
    { id: 'c_emb_nz', kind: 'surface-emboss', target: 'cone6023', faces: coneFaces, sketch: 'c_sk_nz', mode: 'emboss', depth: 1.5, projection: 'wrap' },
  ])), 'c_emb_nz');
  assertStrictValidAndTessellates(coneNegZ, '#6023 2-half cone -Z wrap');
  const coneRaised = coneNegZ.brep.vertices.filter(v => {
    const rAtY = 24 - (12 * v.point[1]) / 36;
    return v.point[1] > 5 && v.point[1] < 30 && Math.hypot(v.point[0], v.point[2]) > rAtY + 0.8;
  });
  assert.ok(coneRaised.length >= 4 && coneRaised.every(v => v.point[2] < -10), 'expected cone emboss strictly on -Z half');
});
