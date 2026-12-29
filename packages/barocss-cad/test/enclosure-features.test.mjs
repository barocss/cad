import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  CadPartError,
  checkBrep,
  encodeBinaryStl,
  evaluateCadPart,
  exportStep,
  importStep,
  tessellateBrep,
} from '../dist/index.js';
import { createBoxBrep } from '../dist/api/index.js';
import { measureWallThickness } from '../dist/features/enclosure-features.js';

const doc = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

function assertStrictSolid(out, label) {
  const brep = out.brep;
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `${label}: strict B-rep failed: ${check.issues.join('; ')}`);
  assert.equal(brep.bodies.length, 1, `${label}: expected 1 body`);
  assert.equal(brep.bodies[0].kind, 'solid', `${label}: expected solid body`);
  assert.ok(brep.shells.every(s => s.closed), `${label}: all shells must be closed`);
  const mass = brepMassProperties(brep, 1);
  assert.ok(Number.isFinite(mass.volume) && mass.volume > 0, `${label}: expected positive volume`);
  return { brep, check, mass };
}

test('mounting-boss: undrafted boss with pilot hole and 4 radial stiffening ribs on shelled floor', () => {
  const res = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 24 },
    { id: 'sh', kind: 'shell', target: 'box', open: ['box.top'], thickness: 3 },
    {
      id: 'boss',
      kind: 'mounting-boss',
      target: 'sh',
      face: 'sh.floor',
      center: [40, 30],
      outerDiameter: 12,
      height: 14,
      holeDiameter: 4,
      holeDepth: 11,
      ribCount: 4,
      ribThickness: 1.8,
      ribHeight: 9,
      ribLength: 6,
    },
  ]));
  const baseVol = brepMassProperties(
    evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 24 },
      { id: 'sh', kind: 'shell', target: 'box', open: ['box.top'], thickness: 3 },
    ])).outputs[0].brep,
    1,
  ).volume;
  const { mass } = assertStrictSolid(res.outputs[0], 'undrafted mounting-boss');
  assert.ok(mass.volume > baseVol + 1000, `expected boss+ribs to add volume (base=${baseVol}, got=${mass.volume})`);
});

test('mounting-boss: drafted boss (2 deg) with pilot hole and radial ribs passes strict B-rep', () => {
  const res = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 60] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 4 },
    {
      id: 'boss',
      kind: 'mounting-boss',
      target: 'plate',
      face: 'plate.top',
      center: [30, 30],
      outerDiameter: 14,
      height: 16,
      holeDiameter: 4.5,
      holeDepth: 12,
      draft: 2,
      ribCount: 4,
      ribThickness: 2,
      ribHeight: 10,
      ribLength: 6,
    },
  ]));
  const { mass } = assertStrictSolid(res.outputs[0], 'drafted mounting-boss');
  assert.ok(mass.volume > 15500, `expected drafted boss volume > 15500, got ${mass.volume}`);
});

test('lip-groove: inner lip, outer lip, and mating rabbet groove on shelled rectangular and circular enclosures', () => {
  const rectShell = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 70] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 26 },
    { id: 'sh', kind: 'shell', target: 'box', open: ['box.top'], thickness: 3 },
  ];
  const baseVol = brepMassProperties(evaluateCadPart(doc(rectShell)).outputs[0].brep, 1).volume;

  const innerLip = evaluateCadPart(doc([
    ...rectShell,
    { id: 'lip', kind: 'lip-groove', target: 'sh', face: 'box.top', lipHeight: 2.5, lipThickness: 1.5, clearance: 0.15, side: 'inner', mode: 'lip' },
  ]));
  const rInner = assertStrictSolid(innerLip.outputs[0], 'inner lip');
  assert.ok(rInner.mass.volume > baseVol + 500, 'inner lip should add rim material');

  const outerLip = evaluateCadPart(doc([
    ...rectShell,
    { id: 'lip', kind: 'lip-groove', target: 'sh', face: 'box.top', lipHeight: 2.5, lipThickness: 1.5, clearance: 0.15, side: 'outer', mode: 'lip' },
  ]));
  const rOuter = assertStrictSolid(outerLip.outputs[0], 'outer lip');
  assert.ok(rOuter.mass.volume > baseVol + 500, 'outer lip should add rim material');

  const innerGroove = evaluateCadPart(doc([
    ...rectShell,
    { id: 'grv', kind: 'lip-groove', target: 'sh', face: 'box.top', lipHeight: 2.5, lipThickness: 1.5, clearance: 0.15, side: 'inner', mode: 'groove' },
  ]));
  const rGroove = assertStrictSolid(innerGroove.outputs[0], 'inner groove');
  assert.ok(rGroove.mass.volume < baseVol - 500, 'inner groove should remove rim material');

  // Circular shelled cup with inner lip.
  const circLip = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 30 },
    { id: 'cyl', kind: 'extrude', sketch: 'sk', height: 22 },
    { id: 'sh', kind: 'shell', target: 'cyl', open: ['cyl.top'], thickness: 3 },
    { id: 'lip', kind: 'lip-groove', target: 'sh', face: 'cyl.top', lipHeight: 2.5, lipThickness: 1.5, clearance: 0.1, side: 'inner' },
  ]));
  assertStrictSolid(circLip.outputs[0], 'circular inner lip');
});

test('snap-fit: tapered cantilever hook with undercut, entry/retention angles on shell rim', () => {
  const res = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 70] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 24 },
    { id: 'sh', kind: 'shell', target: 'box', open: ['box.top'], thickness: 3 },
    {
      id: 'snap1',
      kind: 'snap-fit',
      target: 'sh',
      face: 'box.top',
      position: [50, 1.5],
      direction: 90,
      baseThickness: 2.4,
      tipThickness: 1.4,
      beamLength: 10,
      width: 8,
      hookUndercut: 1.4,
      entryAngle: 30,
      retentionAngle: 85,
    },
    {
      id: 'snap2',
      kind: 'snap-fit',
      target: 'snap1',
      face: 'box.top',
      position: [50, 68.5],
      direction: 270,
      baseThickness: 2.4,
      tipThickness: 1.4,
      beamLength: 10,
      width: 8,
      hookUndercut: 1.4,
      entryAngle: 30,
      retentionAngle: 85,
    },
  ]));
  const { brep } = assertStrictSolid(res.outputs[0], 'dual snap-fit hooks');
  const maxZ = Math.max(...brep.vertices.map(v => v.point[2]));
  assert.ok(maxZ > 35, `expected snap-fit hook to protrude above rim z=24 to >35, got ${maxZ}`);
});

test('vent: linear, honeycomb, and radial patterns (explicit and sketch-bounded) pass strict B-rep', () => {
  const plate = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 70] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 3 },
  ];
  const baseVol = 100 * 70 * 3;

  const linearRes = evaluateCadPart(doc([
    ...plate,
    { id: 'vlin', kind: 'vent', target: 'plate', face: 'plate.top', boundary: 'rectangle', center: [50, 35], width: 50, height: 36, pattern: 'linear', rimWidth: 2, sparWidth: 2, slotWidth: 3 },
  ]));
  const rLin = assertStrictSolid(linearRes.outputs[0], 'linear vent');
  assert.ok(rLin.mass.volume < baseVol - 500, 'linear vent should cut volume');

  const hexRes = evaluateCadPart(doc([
    ...plate,
    { id: 'vhex', kind: 'vent', target: 'plate', face: 'plate.top', boundary: 'rectangle', center: [50, 35], width: 54, height: 42, pattern: 'honeycomb', rimWidth: 2, sparWidth: 2, slotWidth: 6 },
  ]));
  const rHex = assertStrictSolid(hexRes.outputs[0], 'honeycomb vent');
  assert.ok(rHex.mass.volume < baseVol - 500, 'honeycomb vent should cut volume');

  const radRes = evaluateCadPart(doc([
    ...plate,
    { id: 'vsk', kind: 'sketch', profile: 'circle', center: [50, 35], radius: 24 },
    { id: 'vrad', kind: 'vent', target: 'plate', face: 'plate.top', sketch: 'vsk', pattern: 'radial', rimWidth: 2, sparWidth: 2.5, slotWidth: 3.5, spokeCount: 6 },
  ]));
  const rRad = assertStrictSolid(radRes.outputs[0], 'radial sketch-bounded vent');
  assert.ok(rRad.mass.volume < baseVol - 500, 'radial vent should cut volume');
});

test('combined injection-molded enclosure (shell + lip + drafted bosses + snap-fits + radial & linear vents) passes strict B-rep, STEP, and STL export', () => {
  const res = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 80] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 28 },
    { id: 'sh', kind: 'shell', target: 'box', open: ['box.top'], thickness: 3 },
    { id: 'lip', kind: 'lip-groove', target: 'sh', face: 'box.top', lipHeight: 2.5, lipThickness: 1.5, clearance: 0.15, side: 'inner', mode: 'lip' },
    { id: 'vfloor', kind: 'vent', target: 'lip', face: 'sh.floor', boundary: 'circle', center: [60, 40], width: 34, pattern: 'radial', rimWidth: 2, sparWidth: 2.5, slotWidth: 3.5, spokeCount: 6 },
    { id: 'vside', kind: 'vent', target: 'vfloor', face: 'box.side1', boundary: 'rectangle', center: [40, 14], width: 42, height: 14, pattern: 'linear', rimWidth: 1.5, sparWidth: 2, slotWidth: 2.5 },
    { id: 'boss1', kind: 'mounting-boss', target: 'vside', face: 'sh.floor', center: [16, 16], outerDiameter: 10, height: 16, holeDiameter: 3.5, holeDepth: 12, draft: 1.5, ribCount: 4, ribThickness: 1.6, ribHeight: 10, ribLength: 5 },
    { id: 'boss2', kind: 'mounting-boss', target: 'boss1', face: 'sh.floor', center: [104, 16], outerDiameter: 10, height: 16, holeDiameter: 3.5, holeDepth: 12, draft: 1.5, ribCount: 4, ribThickness: 1.6, ribHeight: 10, ribLength: 5 },
    { id: 'snap1', kind: 'snap-fit', target: 'boss2', face: 'box.top', position: [60, 1.5], direction: 90, baseThickness: 2.2, tipThickness: 1.3, beamLength: 10, width: 10, hookUndercut: 1.4, entryAngle: 30, retentionAngle: 85 },
    { id: 'snap2', kind: 'snap-fit', target: 'snap1', face: 'box.top', position: [60, 78.5], direction: 270, baseThickness: 2.2, tipThickness: 1.3, beamLength: 10, width: 10, hookUndercut: 1.4, entryAngle: 30, retentionAngle: 85 },
  ]));
  const { brep } = assertStrictSolid(res.outputs[0], 'full injection-molded enclosure');

  // STEP export + re-import check.
  const step = exportStep(brep, { name: 'enclosure-1195' });
  assert.ok(step.includes('ISO-10303-21;') && step.includes('MANIFOLD_SOLID_BREP'), 'STEP export must emit valid AP214 manifold solid');
  const imported = importStep(step, { id: 'enclosure_reimport' });
  assert.equal(checkBrep(imported, { strict: true }).valid, true, 're-imported STEP solid must pass strict B-rep check');

  // Binary STL export check.
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 });
  assert.ok(mesh.indices.length >= 300, 'tessellated enclosure mesh must have triangles');
  const stl = encodeBinaryStl(mesh.positions, mesh.indices);
  assert.ok(stl.byteLength === 84 + (mesh.indices.length / 3) * 50, 'binary STL byte length must match triangle count');
});

test('enclosure features: parametric updates and invalid parameter refusals', () => {
  // Parametric mounting boss re-evaluation.
  const p1 = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 4 },
    { id: 'boss', kind: 'mounting-boss', target: 'plate', face: 'plate.top', center: [25, 25], outerDiameter: { parameter: 'od' }, height: { parameter: 'h' }, holeDiameter: 3, holeDepth: 6 },
  ], { od: 10, h: 10 }));
  const p2 = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 4 },
    { id: 'boss', kind: 'mounting-boss', target: 'plate', face: 'plate.top', center: [25, 25], outerDiameter: { parameter: 'od' }, height: { parameter: 'h' }, holeDiameter: 3, holeDepth: 6 },
  ], { od: 14, h: 14 }));
  const m1 = assertStrictSolid(p1.outputs[0], 'parametric boss small').mass;
  const m2 = assertStrictSolid(p2.outputs[0], 'parametric boss large').mass;
  assert.ok(m2.volume > m1.volume + 500, 'increasing parametric OD/height must grow boss volume');

  // Refusal: holeDiameter too wide for drafted boss top.
  assert.throws(() => evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 4 },
    { id: 'boss', kind: 'mounting-boss', target: 'plate', face: 'plate.top', center: [25, 25], outerDiameter: 8, height: 20, holeDiameter: 7, holeDepth: 10, draft: 5 },
  ])), /leaves less than 0\.1 mm wall/);

  // Refusal: lip-groove on a solid cap without an inner cavity loop.
  assert.throws(() => evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 10 },
    { id: 'lip', kind: 'lip-groove', target: 'plate', face: 'plate.top', lipHeight: 2, lipThickness: 1.5 },
  ])), /open shelled rim face/);

  // Refusal: lip-groove thickness exceeds rim wall thickness.
  assert.throws(() => evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 20 },
    { id: 'sh', kind: 'shell', target: 'box', open: ['box.top'], thickness: 2 },
    { id: 'lip', kind: 'lip-groove', target: 'sh', face: 'box.top', lipHeight: 2, lipThickness: 2.5, clearance: 0 },
  ])), /exceeds the rim wall thickness/);

  // Refusal: snap-fit invalid entryAngle.
  assert.throws(() => evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 4 },
    { id: 'snap', kind: 'snap-fit', target: 'plate', face: 'plate.top', position: [25, 25], baseThickness: 2, tipThickness: 1.2, beamLength: 10, width: 6, hookUndercut: 1, entryAngle: 95 },
  ])), /entryAngleDeg must be between 5 and 85/);

  // Refusal: vent rimWidth larger than half width.
  assert.throws(() => evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 3 },
    { id: 'v', kind: 'vent', target: 'plate', face: 'plate.top', boundary: 'rectangle', center: [25, 25], width: 20, height: 20, pattern: 'linear', rimWidth: 12, sparWidth: 2, slotWidth: 3 },
  ])), /rimWidth is too large/);
});

test('#5052: measureWallThickness normalizes non-unit normal vectors and guards degenerate normals', () => {
  const box = createBoxBrep(40, 30, 20, { id: 'box_5052' });
  assert.equal(checkBrep(box, { strict: true }).valid, true);

  const tUnit = measureWallThickness(box, [0, 0, 20], [0, 0, 1]);
  const tDouble = measureWallThickness(box, [0, 0, 20], [0, 0, 2]);
  const tHalf = measureWallThickness(box, [0, 0, 20], [0, 0, 0.5]);
  const tLarge = measureWallThickness(box, [0, 0, 20], [0, 0, 100]);

  assert.ok(Math.abs(tUnit - 20) <= 1e-2, `unit normal expected 20 ± 1e-2, got ${tUnit}`);
  assert.ok(Math.abs(tDouble - 20) <= 1e-2, `|normal|=2 expected 20 ± 1e-2, got ${tDouble}`);
  assert.ok(Math.abs(tHalf - 20) <= 1e-2, `|normal|=0.5 expected 20 ± 1e-2, got ${tHalf}`);
  assert.ok(Math.abs(tLarge - 20) <= 1e-2, `|normal|=100 expected 20 ± 1e-2, got ${tLarge}`);
  assert.ok(Math.abs(tDouble - tUnit) <= 1e-9, `non-unit normal should match unit normal exactly`);
  assert.ok(Math.abs(tHalf - tUnit) <= 1e-9, `half normal should match unit normal exactly`);

  assert.equal(measureWallThickness(box, [0, 0, 20], [0, 0, 0]), Infinity);
  assert.equal(measureWallThickness(box, [0, 0, 20], [0, 0, Number.NaN]), Infinity);
  assert.equal(measureWallThickness(box, [0, 0, 20], [0, 0, Number.POSITIVE_INFINITY]), Infinity);
});

test('#5372: mounting-boss radial ribs clip cleanly to shelled housing inner floor without protruding through outer walls', () => {
  // Exact #5372 repro: 80x60x28 open-top shell (2.5 mm wall) + mounting boss Ø10x14 (draft 1.5°, 4 ribs, ribLength=5)
  // placed at y=50.5 so an unclipped +Y rib would reach y = 50.5 + 5 + 5 = 60.5 mm (+0.5 mm past outer wall Y=60!).
  for (const draft of [1.5, 0]) {
    for (const ribAngle of [0, 45]) {
      const res = evaluateCadPart(doc([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
        { id: 'box', kind: 'extrude', sketch: 'sk', height: 28 },
        { id: 'sh', kind: 'shell', target: 'box', open: ['box.top'], thickness: 2.5 },
        {
          id: 'boss',
          kind: 'mounting-boss',
          target: 'sh',
          face: 'sh.floor',
          center: [40, 50.5],
          outerDiameter: 10,
          height: 14,
          holeDiameter: 3.5,
          holeDepth: 11,
          draft,
          ribCount: 4,
          ribThickness: 1.6,
          ribHeight: 9,
          ribLength: 5,
          ribAngle,
        },
      ]));
      const out = res.outputs[0];
      const { mass } = assertStrictSolid(out, `clipped mounting-boss draft=${draft} angle=${ribAngle}`);
      const xs = out.brep.vertices.map(v => v.point[0]);
      const ys = out.brep.vertices.map(v => v.point[1]);
      const zs = out.brep.vertices.map(v => v.point[2]);
      const minX = Math.min(...xs), maxX = Math.max(...xs);
      const minY = Math.min(...ys), maxY = Math.max(...ys);
      const minZ = Math.min(...zs), maxZ = Math.max(...zs);
      assert.ok(minX >= -1e-6 && maxX <= 80 + 1e-6, `X bounds [${minX}, ${maxX}] escaped [0, 80]`);
      assert.ok(minY >= -1e-6 && maxY <= 60 + 1e-6, `Y bounds [${minY}, ${maxY}] protruded past outer wall Y=60`);
      assert.ok(minZ >= -1e-6 && maxZ <= 28 + 1e-6, `Z bounds [${minZ}, ${maxZ}] escaped [0, 28]`);
      assert.ok(mass.volume > 29212, `expected boss to add positive volume above shell 29212, got ${mass.volume}`);
    }
  }
});

test('#5429: mounting-boss and snap-fit enforce housing cavity height and outer-wall punch-through safe limits', () => {
  const baseHousing = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 28 },
    { id: 'sh', kind: 'shell', target: 'box', open: ['box.top'], thickness: 2.5 },
  ];

  // 1. Boss height 60 mm > 25.5 mm cavity depth must refuse with safe max 25.5 mm
  assert.throws(
    () => evaluateCadPart(doc([
      ...baseHousing,
      { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 10, height: 60 },
    ])),
    e => e instanceof CadPartError && e.code === 'PARAMETER' && /25\.5/.test(e.message),
  );

  // 2. Boss negative ribCount and pilotDiameter >= outerDiameter must refuse
  assert.throws(
    () => evaluateCadPart(doc([
      ...baseHousing,
      { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 10, height: 14, ribCount: -1 },
    ])),
    e => e instanceof CadPartError && e.code === 'PARAMETER' && /ribCount/.test(e.message),
  );
  assert.throws(
    () => evaluateCadPart(doc([
      ...baseHousing,
      { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 10, height: 14, holeDiameter: 12, holeDepth: 8 },
    ])),
    e => e instanceof CadPartError && e.code === 'PARAMETER' && /holeDiameter/.test(e.message),
  );

  // 3. Snap-fit hookUndercut = 25 mm > beamLength = 10 mm and outer-wall punch-through must refuse
  assert.throws(
    () => evaluateCadPart(doc([
      ...baseHousing,
      { id: 'snap', kind: 'snap-fit', target: 'sh', face: 'box.top', position: [40, 1.25], direction: 90, baseThickness: 2, tipThickness: 1.2, beamLength: 10, width: 8, hookUndercut: 25 },
    ])),
    e => e instanceof CadPartError && e.code === 'PARAMETER' && /hookUndercut/.test(e.message),
  );
  // Outward-pointing barb inside housing cavity (on sh.floor, 3.5 mm from Y=0 outer wall) with hookUndercut=5 mm punches through outer wall
  assert.throws(
    () => evaluateCadPart(doc([
      ...baseHousing,
      { id: 'snap', kind: 'snap-fit', target: 'sh', face: 'sh.floor', position: [40, 3.5], direction: 270, baseThickness: 2, tipThickness: 1.2, beamLength: 10, width: 8, hookUndercut: 5 },
    ])),
    e => e instanceof CadPartError && e.code === 'PARAMETER' && /outer wall/i.test(e.message),
  );
});

test('#5617: oriented diagonal/side-wall rib and grid vent cutout stay strict manifold with exact volumes and refusals', () => {
  // 1. Diagonal floor rib on shelled box: exact added volume = hypot(30, 20) * 1.5 * 6
  const baseDoc = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 20 },
    { id: 'sh', kind: 'shell', target: 'box', open: ['box.top'], thickness: 2 },
  ];
  const baseVol = brepMassProperties(evaluateCadPart(doc(baseDoc)).outputs[0].brep, 1).volume;
  const diagRes = evaluateCadPart(doc([
    ...baseDoc,
    { id: 'rib_diag', kind: 'rib', target: 'sh', min: [-16, -11, 1.5], max: [16, 11, 8], from: [-15, -10, 1.5], to: [15, 10, 1.5], thickness: 1.5, height: 6.5, normal: [0, 0, 1] },
  ]));
  const diagBrep = diagRes.outputs[0].brep;
  assert.equal(checkBrep(diagBrep, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(diagBrep, 1).volume - baseVol - Math.hypot(30, 20) * 1.5 * 6) < 1e-2);

  // 2. Side-wall horizontal rib (+X outer wall): exact added volume = 20 * 1.5 * 5
  const sideRes = evaluateCadPart(doc([
    ...baseDoc,
    { id: 'rib_side', kind: 'rib', target: 'sh', min: [29.5, -10, 7], max: [35, 10, 9], from: [29.5, -10, 8], to: [29.5, 10, 8], thickness: 1.5, height: 5.5, normal: [1, 0, 0] },
  ]));
  const sideBrep = sideRes.outputs[0].brep;
  assert.equal(checkBrep(sideBrep, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(sideBrep, 1).volume - baseVol - 20 * 1.5 * 5) < 1e-2);

  // 3. Oriented rib input refusals
  assert.throws(() => evaluateCadPart(doc([
    ...baseDoc,
    { id: 'bad1', kind: 'rib', target: 'sh', min: [-1, -1, 0], max: [1, 1, 2], from: [0, 0, 1], to: [10, 0, 1], thickness: 1.5, height: 5, normal: [0, 0, 0] },
  ])), /non-zero/);
  assert.throws(() => evaluateCadPart(doc([
    ...baseDoc,
    { id: 'bad2', kind: 'rib', target: 'sh', min: [-1, -1, 0], max: [1, 1, 2], from: [0, 0, 1], to: [10, 0, 4], thickness: 1.5, height: 5, normal: [0, 0, 1] },
  ])), /perpendicular/);
  assert.throws(() => evaluateCadPart(doc([
    ...baseDoc,
    { id: 'bad3', kind: 'rib', target: 'sh', min: [-1, -1, 0], max: [1, 1, 2], from: [0, 0, 1], to: [10, 0, 1], thickness: 1.5 },
  ])), /together/);

  // 4. Orthogonal grid vent cutout on 3 mm plate: 5 x 3 = 15 cells of 3 x 3 x 3 = 405 mm^3 removed
  const plateDoc = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 3 },
  ];
  const plateVol = brepMassProperties(evaluateCadPart(doc(plateDoc)).outputs[0].brep, 1).volume;
  const gridRes = evaluateCadPart(doc([
    ...plateDoc,
    { id: 'vg', kind: 'vent', target: 'plate', face: 'plate.top', boundary: 'rectangle', center: [0, 0], width: 20, height: 12, pattern: 'grid', rimWidth: 0, sparWidth: 1, slotWidth: 3 },
  ]));
  const gridBrep = gridRes.outputs[0].brep;
  assert.equal(checkBrep(gridBrep, { strict: true }).valid, true);
  assert.ok(Math.abs(plateVol - brepMassProperties(gridBrep, 1).volume - 405) < 1e-2);
});

test('#5897: mounting-boss radial ribs discard detached sliver nubs beyond an intersecting floor rib', () => {
  const baseDoc = [
    {
      id: 'sk', kind: 'sketch', profile: 'loop',
      segments: [
        { kind: 'line', start: [-34, -30] },
        { kind: 'arc', start: [34, -30], center: [34, -24], direction: 'ccw' },
        { kind: 'line', start: [40, -24] },
        { kind: 'arc', start: [40, 24], center: [34, 24], direction: 'ccw' },
        { kind: 'line', start: [34, 30] },
        { kind: 'arc', start: [-34, 30], center: [-34, 24], direction: 'ccw' },
        { kind: 'line', start: [-40, 24] },
        { kind: 'arc', start: [-40, -24], center: [-34, -24], direction: 'ccw' },
      ],
    },
    { id: 'housing', kind: 'extrude', sketch: 'sk', height: 30 },
    { id: 'sh', kind: 'shell', target: 'housing', open: ['housing.top'], thickness: 4 },
    { id: 'r1', kind: 'rib', target: 'sh', min: [-30, 16.4, 3.5], max: [30, 19.6, 14], from: [-30, 18, 3.5], to: [30, 18, 3.5], thickness: 3.2, height: 10.5, normal: [0, 0, 1] },
  ];

  // Boss at (0,0,4) od=20 (outerRadius=10) with ribs=4 (default ribLength=2*outerRadius=20 reaches y=20,
  // crossing the existing rib spanning y=[16.4, 19.6]). The detached [19.6, 20.0] 0.4 mm sliver must be discarded.
  for (const draftAngle of [0, 2]) {
    const res = evaluateCadPart(doc([
      ...baseDoc,
      {
        id: 'b1', kind: 'mounting-boss', target: 'sh',
        face: 'sh.floor', center: [0, 0], outerDiameter: 20, innerDiameter: 10, height: 8,
        draftAngle,
        ribs: { count: 4, thickness: 2, height: 5.2, length: 10, angleOffset: 0 },
      },
    ]));
    const brep = res.outputs[0].brep;
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `draft=${draftAngle}: strict B-Rep failed`);

    // Verify no boss rib face/edge extends past the crossing rib at y = 19.6 (where the 0.4 mm detached nub used to live).
    const vMap = new Map(brep.vertices.map(v => [v.id, v.point]));
    const detachedNubEdges = brep.edges.filter(e => {
      if (!e.name?.includes('b1.rib')) return false;
      const p0 = vMap.get(e.vertices[0]);
      const p1 = vMap.get(e.vertices[1]);
      return p0 && p1 && Math.max(p0[1], p1[1]) > 16.5;
    });
    assert.equal(detachedNubEdges.length, 0, `draft=${draftAngle}: found detached boss rib nub edge(s): ${detachedNubEdges.map(e => e.name).join(', ')}`);
  }
});
