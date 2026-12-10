import { registerCadFramesOperations } from '@barocss/cad-frames';
registerCadFramesOperations();
import {
  buildBellcrank,
  buildClevisFork,
  buildEyeBolt,
  buildHandwheel,
  buildHexStandoff,
  buildJawCoupling,
  buildLobedKnob,
  buildPillowBlock,
  buildPipeFlange,
  buildShaftCollar,
  compressionSpring,
  registerCadPartsOperations,
  shaftSolid,
  spurGear,
} from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadSheetOperations } from '@barocss/cad-sheet';
registerCadSheetOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep,
  evaluateCadPart,
  transformBrep,
  type Brep,
  type CadPartDocument,
} from '@barocss/cad';
import {
  explodeBreps,
  inspectBreps,
  PRINCIPAL_VIEW_IDS,
  projectBreps,
  projectSixViews,
  renderPng,
  renderSvg,
} from '../src/index.js';

const IDENTITY_3X3 = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;
const STANDOFF_CENTERS: readonly (readonly [number, number])[] = [
  [-118, 42],
  [-86, 42],
  [-118, 74],
  [-86, 74],
];

const failPart = (code: string, message: string): never => {
  throw new Error(`${code}: ${message}`);
};
const rotX = (a: number): readonly number[] => {
  const c = Math.cos(a), s = Math.sin(a);
  return [1, 0, 0, 0, c, -s, 0, s, c];
};
const rotY = (a: number): readonly number[] => {
  const c = Math.cos(a), s = Math.sin(a);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
};
const rotZ = (a: number): readonly number[] => {
  const c = Math.cos(a), s = Math.sin(a);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
};
const mul3 = (A: readonly number[], B: readonly number[]): readonly number[] => [
  A[0] * B[0] + A[1] * B[3] + A[2] * B[6], A[0] * B[1] + A[1] * B[4] + A[2] * B[7], A[0] * B[2] + A[1] * B[5] + A[2] * B[8],
  A[3] * B[0] + A[4] * B[3] + A[5] * B[6], A[3] * B[1] + A[4] * B[4] + A[5] * B[7], A[3] * B[2] + A[4] * B[5] + A[5] * B[8],
  A[6] * B[0] + A[7] * B[3] + A[8] * B[6], A[6] * B[1] + A[7] * B[4] + A[8] * B[7], A[6] * B[2] + A[7] * B[5] + A[8] * B[8],
];
const place = (brep: Brep, matrix: readonly number[], offset: readonly [number, number, number]) =>
  transformBrep(brep, { matrix, offset });

interface PlacedSubsystemPart {
  readonly name: string;
  readonly brep: Brep;
  readonly color: string;
}

/**
 * Multi-subsystem Industrial Servo Gearbox & Actuator Test Bench exercising all 4 CAD packages:
 * Solid (extrude/revolve/booleans/3D NURBS sweep-curve), Mechanical Parts (meshing 18T/28T spur gears,
 * pillow blocks, stepped shafts, handwheel, shaft collar, jaw coupling, weld-neck pipe flange, eye bolt,
 * bellcrank, clevis fork, helical compression spring, lobed knob, hex standoffs), Sheet Metal (3-louver
 * ventilated rear guard), Structural Frames (rect-tube column + bolted base plate), and SubD dome.
 */
function buildIndustrialTestBench(): readonly PlacedSubsystemPart[] {
  const Z_SHAFT = 42;
  const Y_OUTPUT = 57.5; // exact center distance for m=2.5, z1=18, z2=28
  const assembly: PlacedSubsystemPart[] = [];

  // 1. Machined bedplate with corner holes & recessed lightening pocket.
  const baseDoc: CadPartDocument = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [-140, -92], max: [148, 114] },
      { id: 'plate', kind: 'extrude', sketch: 's', height: 12, from: -12 },
      { id: 'h1', kind: 'hole', target: 'plate', center: [-126, -78], radius: 5 },
      { id: 'h2', kind: 'hole', target: 'h1', center: [134, -78], radius: 5 },
      { id: 'h3', kind: 'hole', target: 'h2', center: [-126, 100], radius: 5 },
      { id: 'h4', kind: 'hole', target: 'h3', center: [134, 100], radius: 5 },
      { id: 'p1s', kind: 'sketch', plane: { origin: [0, 0, -4], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [-112, -78], max: [-78, -56] },
      { id: 'p1t', kind: 'extrude', sketch: 'p1s', height: 6 },
      { id: 'bed', kind: 'difference', target: 'h4', tool: 'p1t' },
    ],
  };
  assembly.push({ name: 'bedplate', brep: evaluateCadPart(baseDoc).outputs[0].brep, color: '#cbd5e1' });

  // 2. Pillow block bearings + stepped main shaft + handwheel + shaft collar.
  const pbBase = buildPillowBlock({
    boreDiameter: 20, housingOuterDiameter: 44, centerHeight: Z_SHAFT,
    housingWidth: 22, baseLength: 112, baseWidth: 26, baseThickness: 12,
    boltSpacing: 78, boltHoleDiameter: 9, boltSlotLength: 14, greaseBossHeight: 5,
  }, 'pb', failPart);
  assembly.push({ name: 'pillow-block-left', brep: place(pbBase, rotZ(Math.PI / 2), [-52, 0, 0]), color: '#64748b' });
  assembly.push({ name: 'pillow-block-right', brep: place(pbBase, rotZ(Math.PI / 2), [42, 0, 0]), color: '#64748b' });

  const mainShaft = shaftSolid({
    id: 'main-shaft',
    steps: [
      { length: 24, diameter: 14 },
      { length: 148, diameter: 20 },
      { length: 26, diameter: 16 },
    ],
  }).brep;
  assembly.push({ name: 'main-shaft', brep: place(mainShaft, rotY(Math.PI / 2), [-102, 0, Z_SHAFT]), color: '#94a3b8' });

  const handwheel = buildHandwheel({
    outerDiameter: 76, rimDiameter: 12, spokeCount: 3, spokeWidth: 8, spokeThickness: 6,
    hubDiameter: 24, hubHeight: 18, boreDiameter: 14, keywayWidth: 5, keywayDepth: 2.3,
    handleHeight: 24, handleDiameter: 10,
  }, 'hw', failPart);
  assembly.push({ name: 'handwheel', brep: place(handwheel, rotY(-Math.PI / 2), [-80, 0, Z_SHAFT]), color: '#dc2626' });

  const collar = buildShaftCollar({
    style: 'split-clamp', boreDiameter: 20, outerDiameter: 36, width: 12,
    chamfer: 1, screwDiameter: 5, screwCount: 1, slitWidth: 2,
  }, 'sc', failPart);
  assembly.push({ name: 'shaft-collar', brep: place(collar, rotY(Math.PI / 2), [-36, 0, Z_SHAFT]), color: '#334155' });

  // 3. Meshing 18T/28T spur gear pair + output shaft + pedestal + pipe flange + eye bolt.
  const gear18 = spurGear({ module: 2.5, teeth: 18, faceWidth: 16, boreDiameter: 20 }).brep;
  const gear28 = spurGear({ module: 2.5, teeth: 28, faceWidth: 16, boreDiameter: 20 }).brep;
  assembly.push({ name: 'pinion-gear-18t', brep: place(gear18, rotY(Math.PI / 2), [-14, 0, Z_SHAFT]), color: '#f59e0b' });
  assembly.push({ name: 'bull-gear-28t', brep: place(gear28, mul3(rotY(Math.PI / 2), rotZ(Math.PI / 28)), [-14, Y_OUTPUT, Z_SHAFT]), color: '#d97706' });

  const outShaft = shaftSolid({ id: 'out-shaft', steps: [{ length: 82, diameter: 20 }] }).brep;
  assembly.push({ name: 'output-shaft', brep: place(outShaft, rotY(Math.PI / 2), [-24, Y_OUTPUT, Z_SHAFT]), color: '#94a3b8' });

  const pedestalDoc: CadPartDocument = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [14, Y_OUTPUT - 26], max: [48, Y_OUTPUT + 26] },
      { id: 'block', kind: 'extrude', sketch: 'bs', height: 74 },
      { id: 'bore-sk', kind: 'sketch', plane: { origin: [12, Y_OUTPUT, Z_SHAFT], normal: [1, 0, 0], xAxis: [0, 1, 0] }, profile: 'circle', center: [0, 0], radius: 11 },
      { id: 'bore-tool', kind: 'extrude', sketch: 'bore-sk', height: 40 },
      { id: 'ped', kind: 'difference', target: 'block', tool: 'bore-tool' },
    ],
  };
  assembly.push({ name: 'output-pedestal', brep: evaluateCadPart(pedestalDoc).outputs[0].brep, color: '#3b82f6' });

  const pipeFlange = buildPipeFlange({
    style: 'weld-neck', outerDiameter: 68, flangeThickness: 10, boreDiameter: 20,
    boltCircleDiameter: 50, boltCount: 6, boltHoleDiameter: 6,
    raisedFaceDiameter: 36, raisedFaceHeight: 2, hubDiameter: 34, hubHeight: 12, neckDiameter: 26,
  }, 'pf', failPart);
  assembly.push({ name: 'output-flange', brep: place(pipeFlange, rotY(Math.PI / 2), [48, Y_OUTPUT, Z_SHAFT]), color: '#2563eb' });

  const eyeBolt = buildEyeBolt({
    style: 'bolt', eyeInnerDiameter: 14, ringDiameter: 7, shoulderDiameter: 20,
    shoulderHeight: 5, shankDiameter: 10, shankLength: 14, boreDiameter: 0, boreDepth: 0,
  }, 'eb', failPart);
  assembly.push({ name: 'lifting-eye-bolt', brep: place(eyeBolt, IDENTITY_3X3, [31, Y_OUTPUT, 74]), color: '#eab308' });

  // 4. Mated jaw coupling pair + revolved finned servo motor housing.
  const jaw = buildJawCoupling({
    outerDiameter: 42, hubLength: 18, jawHeight: 14, jawCount: 3, jawInnerDiameter: 24,
    jawFillRatio: 0.45, boreDiameter: 16, keywayWidth: 5, keywayDepth: 2.3, setScrewDiameter: 5,
  }, 'jc', failPart);
  assembly.push({ name: 'jaw-coupling-drive', brep: place(jaw, rotY(Math.PI / 2), [64, 0, Z_SHAFT]), color: '#0ea5e9' });
  assembly.push({ name: 'jaw-coupling-motor', brep: place(jaw, mul3(rotY(-Math.PI / 2), rotZ(Math.PI / 3)), [114, 0, Z_SHAFT]), color: '#0284c7' });

  const motorDoc: CadPartDocument = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      {
        id: 'mprof', kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'polygon',
        points: [
          [8, 0], [28, 0], [28, 8], [24, 8], [24, 14], [28, 14], [28, 20],
          [24, 20], [24, 26], [28, 26], [28, 34], [22, 42], [8, 42],
        ],
      },
      { id: 'motor', kind: 'revolve', sketch: 'mprof', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    ],
  };
  assembly.push({ name: 'servo-motor-housing', brep: place(evaluateCadPart(motorDoc).outputs[0].brep, rotY(Math.PI / 2), [108, 0, Z_SHAFT]), color: '#475569' });

  // 5. Front actuator linkage: bellcrank + clevis fork + compression spring + lobed knob.
  const bellcrank = buildBellcrank({
    armAngle: 90, arm1Length: 42, arm2Length: 36, thickness: 8,
    pivotOuterDiameter: 20, pivotBoreDiameter: 10, endOuterDiameter: 14, endBoreDiameter: 6,
    hubHeight: 6, slotLength: 14, slotWidth: 6, keywayWidth: 0, keywayDepth: 0,
  }, 'bc', failPart);
  assembly.push({ name: 'bellcrank', brep: place(bellcrank, IDENTITY_3X3, [-68, -72, 16]), color: '#10b981' });

  const clevis = buildClevisFork({
    forkLength: 24, forkWidth: 20, forkHeight: 16, slotWidth: 9, slotDepth: 15,
    pinBoreDiameter: 6, shankDiameter: 12, shankLength: 14, rodBoreDiameter: 6, rodBoreDepth: 10,
  }, 'cf', failPart);
  assembly.push({ name: 'clevis-fork', brep: place(clevis, IDENTITY_3X3, [-16, -72, 12]), color: '#059669' });

  const spring = compressionSpring({
    wireDiameter: 2.6, meanDiameter: 18, activeCoils: 6, freeLength: 44, endStyle: 'closed-ground',
  }).brep;
  assembly.push({ name: 'actuator-spring', brep: place(spring, rotY(Math.PI / 2), [6, -72, 20]), color: '#f97316' });

  const knob = buildLobedKnob({
    outerDiameter: 32, gripHeight: 14, lobeCount: 5, scallopRadius: 6, scallopDepth: 3.5,
    hubDiameter: 16, hubHeight: 8, boreDiameter: 6, boreDepth: 12,
    pocketSide: 'top', hexAcrossFlats: 10, hexDepth: 5, topChamfer: 1,
  }, 'lk', failPart);
  assembly.push({ name: 'tension-knob', brep: place(knob, rotY(Math.PI / 2), [52, -72, 20]), color: '#ef4444' });

  // 6. Sheet metal ventilated rear guard with 3 louver hoods.
  const sheetDoc: CadPartDocument = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'sh-sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [96, 86] },
      { id: 'sh-base', kind: 'sheet-base', sketch: 'sh-sk', thickness: 2, bendRadius: 2.5, kFactor: 0.44 },
      {
        id: 'sh-louver', kind: 'sheet-louver', target: 'sh-base', face: 'sh-base.top',
        center: [48, 46], length: 30, width: 7, height: 4.5, count: 3, spacing: 13, angle: 0, direction: 'up',
      },
    ],
  };
  assembly.push({ name: 'sheet-metal-guard', brep: place(evaluateCadPart(sheetDoc).outputs[0].brep, rotX(Math.PI / 2), [-68, 104, 0]), color: '#a855f7' });

  // 7. Structural frame rect-tube column + bolted base plate + 4 hex standoffs + SubD sensor dome.
  const frameDoc: CadPartDocument = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      {
        id: 'col', kind: 'frame-member',
        start: [-102, 58, 8], end: [-102, 58, 30],
        section: { kind: 'rect-tube', width: 28, height: 28, wall: 3, outerRadius: 3 },
      },
      {
        id: 'foot', kind: 'frame-base-plate', target: 'col', face: 'col.start',
        center: [-102, 58], width: 56, length: 56, thickness: 8, cornerRadius: 5,
        boltPattern: '4-bolt', boltHoleDiameter: 6, boltInset: 9,
      },
    ],
  };
  for (const [fi, out] of evaluateCadPart(frameDoc).outputs.entries()) {
    assembly.push({ name: `frame-struct-${fi}`, brep: out.brep, color: '#6366f1' });
  }

  const standoff = buildHexStandoff({ acrossFlats: 10, bodyHeight: 22, boreDiameter: 4.5, style: 'female-female' }).brep;
  for (const [idx, [sx, sy]] of STANDOFF_CENTERS.entries()) {
    assembly.push({ name: `standoff-${idx}`, brep: place(standoff, IDENTITY_3X3, [sx, sy, 8]), color: '#eab308' });
  }

  const subdDoc: CadPartDocument = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      {
        id: 'sensor-subd', kind: 'subd',
        cage: {
          positions: [
            -120, 40, 30, -84, 40, 30, -84, 76, 30, -120, 76, 30,
            -114, 46, 54, -90, 46, 54, -90, 70, 54, -114, 70, 54,
          ],
          faces: [
            [0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4],
            [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
          ],
        },
        levels: 2,
      },
    ],
  };
  assembly.push({ name: 'subd-sensor-dome', brep: evaluateCadPart(subdDoc).outputs[0].brep, color: '#14b8a6' });

  // 8. 3D cubic NURBS swept cooling conduit pipe.
  const conduitDoc: CadPartDocument = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'c-sk', kind: 'sketch', plane: { origin: [120, 0, 70], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: 4.5 },
      {
        id: 'c-pipe', kind: 'sweep-curve', sketch: 'c-sk',
        path: {
          degree: 3,
          knots: [0, 0, 0, 0, 1, 1, 1, 1],
          controlPoints: [
            [120, 0, 70],
            [120, 0, 108],
            [82, -55, 86],
            [68, -72, 34],
          ],
          weights: [1, 1, 1, 1],
        },
      },
    ],
  };
  assembly.push({ name: 'swept-conduit-pipe', brep: evaluateCadPart(conduitDoc).outputs[0].brep, color: '#ec4899' });

  return assembly;
}

test('28-body multi-subsystem industrial assembly exercises vector fallback, colored detail views, raster fill, 6-view framed/labeled sheet, explode, and 3D-clipped cutaway (#2964)', async () => {
  const assembly = buildIndustrialTestBench();
  assert.ok(assembly.length >= 25, `expected >=25 bodies, got ${assembly.length}`);

  let totalFaces = 0;
  for (const part of assembly) {
    const report = checkBrep(part.brep);
    assert.equal(report.valid, true, `invalid B-rep for ${part.name}: ${report.issues.join('; ')}`);
    totalFaces += part.brep.faces.length;
  }
  assert.ok(totalFaces >= 900, `expected >=900 faces across assembly, got ${totalFaces}`);

  const breps = assembly.map(p => p.brep);
  const fills = assembly.map((p, bodyIndex) => ({ bodyIndex, color: p.color }));
  const prefixes = assembly.map(p => `${p.name}/`);

  // 1. Default vector fill projection adapts cleanly without crashing + renders colored detail callout.
  const heroVec = projectBreps(breps, {
    camera: { position: [240, -300, 210], target: [0, 8, 34], up: [0, 0, 1] },
    fills,
    prefixes,
  });
  assert.ok((heroVec.views[0].fills?.length ?? 0) >= 10, 'vector fills should cover multiple subsystems');
  const heroSvg = renderSvg(heroVec, {
    width: 1200,
    height: 900,
    compactFills: true,
    details: [{ id: 'A', region: { shape: 'circle', center: [-6, 18], radius: 36 }, scale: 2 }],
  });
  const detailSlice = heroSvg.slice(heroSvg.indexOf('data-detail="A"'));
  assert.ok(detailSlice.includes('fill="#'), 'magnified detail view must preserve colored fills inside clip-path');

  // 2. Fast O(T) raster fill mode renders full-resolution PNG cleanly.
  const heroRaster = projectBreps(breps, {
    camera: { position: [240, -300, 210], target: [0, 8, 34], up: [0, 0, 1] },
    fills,
    fillMode: 'raster',
    prefixes,
  });
  const rasterPng = await renderPng(heroRaster, { width: 900, height: 675 });
  assert.ok(rasterPng.byteLength > 20000);

  // 3. Six-view orthographic sheet with opt-in frameCells + viewLabels.
  const sixDoc = projectSixViews(breps, { fills, fillMode: 'raster', prefixes });
  assert.deepEqual(sixDoc.views.map(v => v.id), [...PRINCIPAL_VIEW_IDS]);
  const sixPng = await renderPng(sixDoc, { width: 1200, height: 800, hiddenLines: true, frameCells: true });
  assert.ok(sixPng.byteLength > 30000);

  const sixWireDoc = projectSixViews(breps.slice(0, 6), { prefixes: prefixes.slice(0, 6) });
  const sixSvg = renderSvg(sixWireDoc, { frameCells: true, viewLabels: true });
  for (const id of PRINCIPAL_VIEW_IDS) {
    assert.ok(sixSvg.includes(`data-view-label="${id}"`), `expected SVG label for ${id}`);
  }
  assert.ok(sixSvg.includes('class="cell-frame"'), 'expected cell separator frame in SVG');

  // 4. Exploded assembly & 3D-clipped cutaway inspection.
  const exploded = explodeBreps(breps, { explodeFactor: 0.6 });
  assert.equal(exploded.breps.length, breps.length);
  const cutaway = await inspectBreps(breps, {
    camera: { position: [220, -260, 190], target: [0, 12, 36], up: [0, 0, 1] },
    cellSize: 480,
    shading: 'shaded',
    labels: 'none',
    hiddenLines: false,
    clipPlane: { normal: [0, -1, 0], offset: 12 },
    prefixes,
  });
  assert.ok(cutaway.png.byteLength > 10000);
  assert.ok(cutaway.views.camera.visibleFaces.length > 50);
});
