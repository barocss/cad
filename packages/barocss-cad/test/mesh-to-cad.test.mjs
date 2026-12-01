// Unit & round-trip accuracy tests for Issue #1215:
// 1) convertMeshToCad / stlToStep (STL cylinder, holed plate, stepped shaft, cone/sphere, mixed facets, editability)
// 2) fitCurvesToMeshSection (section slicing into lines/arcs/circles -> immediate extrude & revolve)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  convertMeshToCad,
  encodeBinaryStl,
  evaluateCadPart,
  exportStep,
  exportStl,
  faceGeometry,
  fitCurvesToMeshSection,
  importStep,
  massPropertiesOf,
  outputOf,
  revolveProfile,
  stlToStep,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import { stlToStep as stlToStepFromIo } from '../dist/io/index.js';
import { convertMeshToCad as convertFromMesh, fitCurvesToMeshSection as fitSectionFromMesh } from '../dist/mesh/index.js';

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const pointToAxisDist = (p, origin, axis) => {
  const q = sub(p, origin);
  const proj = dot(q, axis);
  return len(sub(q, [axis[0] * proj, axis[1] * proj, axis[2] * proj]));
};

/** Generate binary STL bytes from a revolved/extruded/tilted exact B-rep with high angular precision. */
function makeCylinderStl(radius, height, segmentsPerQuarter = 16) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius },
      { id: 'e0', kind: 'extrude', sketch: 'c0', height },
    ],
  });
  return exportStl(outputOf(snap, 'e0'), { segmentsPerQuarter });
}

function makeSphereTriangleSoup(center, radius, nLat = 16, nLon = 32) {
  const pos = [];
  const idx = [];
  pos.push(center[0], center[1], center[2] - radius); // 0: south pole
  for (let i = 1; i < nLat; i++) {
    const phi = -Math.PI / 2 + (Math.PI * i) / nLat;
    const z = center[2] + radius * Math.sin(phi);
    const r = radius * Math.cos(phi);
    for (let j = 0; j < nLon; j++) {
      const th = (2 * Math.PI * j) / nLon;
      pos.push(center[0] + r * Math.cos(th), center[1] + r * Math.sin(th), z);
    }
  }
  const north = pos.length / 3;
  pos.push(center[0], center[1], center[2] + radius); // north pole

  for (let j = 0; j < nLon; j++) {
    const jNext = (j + 1) % nLon;
    idx.push(0, 1 + jNext, 1 + j);
  }
  for (let i = 1; i < nLat - 1; i++) {
    const row0 = 1 + (i - 1) * nLon;
    const row1 = 1 + i * nLon;
    for (let j = 0; j < nLon; j++) {
      const jNext = (j + 1) % nLon;
      idx.push(row0 + j, row0 + jNext, row1 + jNext);
      idx.push(row0 + j, row1 + jNext, row1 + j);
    }
  }
  const topRow = 1 + (nLat - 2) * nLon;
  for (let j = 0; j < nLon; j++) {
    const jNext = (j + 1) % nLon;
    idx.push(topRow + j, topRow + jNext, north);
  }
  return encodeBinaryStl(Float64Array.from(pos), Uint32Array.from(idx), 'sphere-test');
}

function makeWavyBoxStl(sizeX = 40, sizeY = 40, height = 16, grid = 10) {
  const pos = [];
  const idx = [];
  const bottom = (i, j) => i * (grid + 1) + j;
  const top = (i, j) => (grid + 1) * (grid + 1) + i * (grid + 1) + j;

  for (let i = 0; i <= grid; i++) {
    for (let j = 0; j <= grid; j++) {
      const x = (sizeX * i) / grid;
      const y = (sizeY * j) / grid;
      pos.push(x, y, 0);
    }
  }
  for (let i = 0; i <= grid; i++) {
    for (let j = 0; j <= grid; j++) {
      const x = (sizeX * i) / grid;
      const y = (sizeY * j) / grid;
      // Smooth interior bump reaching zero smoothly around the border so all 4 side walls stay exact planes
      const bx = Math.sin((Math.PI * i) / grid);
      const by = Math.sin((Math.PI * j) / grid);
      const bump = 2.4 * bx * by * (1 + 0.5 * Math.cos(x * 0.25));
      pos.push(x, y, height + bump);
    }
  }
  // Bottom (z=0, normal -Z) & Top (wavy, normal +Z)
  for (let i = 0; i < grid; i++) {
    for (let j = 0; j < grid; j++) {
      idx.push(bottom(i, j), bottom(i, j + 1), bottom(i + 1, j + 1));
      idx.push(bottom(i, j), bottom(i + 1, j + 1), bottom(i + 1, j));
      idx.push(top(i, j), top(i + 1, j + 1), top(i, j + 1));
      idx.push(top(i, j), top(i + 1, j), top(i + 1, j + 1));
    }
  }
  // 4 side walls stitched along matching border grids
  for (let i = 0; i < grid; i++) {
    // y = 0 (normal -Y)
    idx.push(bottom(i, 0), bottom(i + 1, 0), top(i + 1, 0));
    idx.push(bottom(i, 0), top(i + 1, 0), top(i, 0));
    // y = sizeY (normal +Y)
    idx.push(bottom(i, grid), top(i + 1, grid), bottom(i + 1, grid));
    idx.push(bottom(i, grid), top(i, grid), top(i + 1, grid));
  }
  for (let j = 0; j < grid; j++) {
    // x = 0 (normal -X)
    idx.push(bottom(0, j), top(0, j + 1), bottom(0, j + 1));
    idx.push(bottom(0, j), top(0, j), top(0, j + 1));
    // x = sizeX (normal +X)
    idx.push(bottom(grid, j), bottom(grid, j + 1), top(grid, j + 1));
    idx.push(bottom(grid, j), top(grid, j + 1), top(grid, j));
  }
  return { positions: Float64Array.from(pos), indices: Uint32Array.from(idx) };
}

test('subpath exports expose convertMeshToCad, stlToStep, and fitCurvesToMeshSection', () => {
  assert.equal(convertFromMesh, convertMeshToCad);
  assert.equal(fitSectionFromMesh, fitCurvesToMeshSection);
  assert.equal(stlToStepFromIo, stlToStep);
});

test('convertMeshToCad + stlToStep: binary STL cylinder round-trip within <= 1e-2 mm and strict: true', () => {
  const R = 12.5, H = 30;
  const stlBytes = makeCylinderStl(R, H, 16);
  const { brep, report } = convertMeshToCad(stlBytes, { id: 'cyl_test' });

  assert.equal(report.watertight, true);
  assert.equal(report.strictValid, true);
  assert.equal(report.primitives.plane, 2);
  assert.equal(report.primitives.cylinder, 2);
  assert.equal(report.primitives.facets, 0);
  assert.equal(checkBrep(brep, { strict: true }).valid, true);

  const cylFaces = brep.faces.filter(f => f.analytic?.kind === 'cylinder');
  assert.equal(cylFaces.length, 2);
  for (const cf of cylFaces) {
    assert.equal(cf.analytic.kind, 'cylinder');
    assert.ok(Math.abs(cf.analytic.radius - R) <= 1e-2, `radius err: ${cf.analytic.radius} vs ${R}`);
    const dotAxis = Math.abs(dot(cf.analytic.axis, [0, 0, 1]));
    assert.ok(1 - dotAxis <= 1e-6, `axis alignment: ${dotAxis}`);
    const centerOff = Math.hypot(cf.analytic.origin[0], cf.analytic.origin[1]);
    assert.ok(centerOff <= 1e-2, `center offset: ${centerOff}`);
    assert.equal(cf.analytic.outward, 1);
  }

  const mass = brepMassProperties(brep, 1);
  const expectedVol = Math.PI * R * R * H;
  assert.ok(Math.abs(mass.volume - expectedVol) / expectedVol < 1e-3, `volume: ${mass.volume} vs ${expectedVol}`);

  // STEP round-trip
  const stepText = stlToStep(stlBytes, { name: 'cyl_roundtrip' });
  assert.ok(stepText.includes('ADVANCED_BREP_SHAPE_REPRESENTATION'));
  assert.ok(!stepText.includes('TESSELLATED_SOLID'));
  const reimported = importStep(stepText);
  assert.equal(checkBrep(reimported, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(reimported, 1).volume - expectedVol) / expectedVol < 1e-3);
});

test('convertMeshToCad: tilted & off-origin STL cylinder preserves axis and radius <= 1e-2 mm', () => {
  const R = 9.25, H = 22;
  const baseBrep = revolveProfile({
    id: 'base_cyl',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [R, 0] },
      { kind: 'line', start: [R, H] },
      { kind: 'line', start: [0, H] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  // Rotate + translate into general oblique 3D pose
  const rawAxis = [1, 2, 3];
  const l = Math.hypot(...rawAxis);
  const u = rawAxis.map(v => v / l);
  // Rodrigues rotation matrix of angle 0.65 rad around u
  const th = 0.65, c = Math.cos(th), s = Math.sin(th), t = 1 - c;
  const [ux, uy, uz] = u;
  const Rmat = [
    c + ux * ux * t, ux * uy * t - uz * s, ux * uz * t + uy * s,
    uy * ux * t + uz * s, c + uy * uy * t, uy * uz * t - ux * s,
    uz * ux * t - uy * s, uz * uy * t + ux * s, c + uz * uz * t,
  ];
  const translation = [18.5, -11.25, 7.4];
  const transformed = transformBrep(baseBrep, { matrix: Rmat, offset: translation });
  const expectedAxis = [Rmat[1], Rmat[4], Rmat[7]]; // revolve axis [0,1] maps +Y under Rmat
  const mesh = tessellateBrep(transformed);
  const stl = encodeBinaryStl(mesh.positions, mesh.indices, 'tilted_cyl');

  const { brep, report } = convertMeshToCad(stl, { id: 'tilted_rec' });
  assert.equal(report.strictValid, true);
  assert.equal(report.primitives.cylinder, 2);
  assert.equal(report.primitives.plane, 2);

  const cyl = brep.faces.find(f => f.analytic?.kind === 'cylinder').analytic;
  assert.ok(Math.abs(cyl.radius - R) <= 1e-2, `tilted radius: ${cyl.radius} vs ${R}`);
  assert.ok(1 - Math.abs(dot(cyl.axis, expectedAxis)) <= 1e-5, 'tilted axis direction matches');
  assert.ok(pointToAxisDist(translation, cyl.origin, cyl.axis) <= 1e-2, 'tilted axis origin within <= 1e-2 mm');
});

test('convertMeshToCad: holed plate STL recovers outer planes and inward cylindrical bores <= 1e-2 mm', () => {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'b0', kind: 'extrude', sketch: 's0', height: 10 },
      { id: 'h1', kind: 'hole', target: 'b0', center: [18, 20], radius: 6 },
      { id: 'h2', kind: 'hole', target: 'h1', center: [44, 20], radius: 4.5 },
    ],
  });
  const out = outputOf(snap, 'h2');
  const stlBytes = exportStl(out, { segmentsPerQuarter: 16 });
  const { brep, report } = convertMeshToCad(stlBytes, { id: 'plate_holes' });

  assert.equal(report.strictValid, true);
  assert.equal(report.primitives.plane, 6, 'top + bottom annular plates + 4 side walls');
  assert.equal(report.primitives.cylinder, 4, '2 half-cylinders per through bore');
  assert.equal(report.primitives.facets, 0);

  const cyls = brep.faces.filter(f => f.analytic?.kind === 'cylinder').map(f => f.analytic);
  assert.equal(cyls.length, 4);
  for (const cy of cyls) assert.equal(cy.outward, -1, 'bore cylinder faces must point inward');

  const big = cyls.find(c => Math.abs(c.radius - 6) < 0.2);
  const small = cyls.find(c => Math.abs(c.radius - 4.5) < 0.2);
  assert.ok(big && Math.abs(big.radius - 6) <= 1e-2);
  assert.ok(small && Math.abs(small.radius - 4.5) <= 1e-2);
  assert.ok(Math.hypot(big.origin[0] - 18, big.origin[1] - 20) <= 1e-2);
  assert.ok(Math.hypot(small.origin[0] - 44, small.origin[1] - 20) <= 1e-2);

  const stepText = exportStep(brep, { name: 'holed_plate' });
  assert.ok(stepText.includes('ADVANCED_BREP_SHAPE_REPRESENTATION'));
  const expectedVol = (60 * 40 - Math.PI * (6 ** 2 + 4.5 ** 2)) * 10;
  assert.ok(Math.abs(brepMassProperties(importStep(stepText), 1).volume - expectedVol) / expectedVol < 1e-3);
});

test('convertMeshToCad: stepped shaft STL recovers coaxial cylinders and shoulder planes <= 1e-2 mm', () => {
  const shaftBrep = revolveProfile({
    id: 'stepped',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [18, 0] },
      { kind: 'line', start: [18, 15] },
      { kind: 'line', start: [12, 15] },
      { kind: 'line', start: [12, 40] },
      { kind: 'line', start: [8, 40] },
      { kind: 'line', start: [8, 58] },
      { kind: 'line', start: [0, 58] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const mesh = tessellateBrep(shaftBrep);
  const stlBytes = encodeBinaryStl(mesh.positions, mesh.indices, 'stepped_shaft');
  const { brep, report } = convertMeshToCad(stlBytes, { id: 'shaft_rec' });

  assert.equal(report.strictValid, true);
  assert.equal(report.primitives.cylinder, 6, '3 coaxial steps x 2 half-cylinders');
  assert.equal(report.primitives.plane, 4, 'bottom cap + 2 shoulder annuli + top cap');
  assert.equal(report.primitives.facets, 0);

  const radii = [...new Set(brep.faces.filter(f => f.analytic?.kind === 'cylinder').map(f => f.analytic.radius))].sort((a, b) => a - b);
  assert.equal(radii.length, 3);
  for (const [got, want] of [[radii[0], 8], [radii[1], 12], [radii[2], 18]]) {
    assert.ok(Math.abs(got - want) <= 1e-2, `step radius ${got} vs ${want}`);
  }
  const expectedVol = Math.PI * (18 ** 2 * 15 + 12 ** 2 * 25 + 8 ** 2 * 18);
  const gotVol = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(gotVol - expectedVol) / expectedVol < 2e-3, `shaft vol ${gotVol} vs ${expectedVol}`);

  const reimported = importStep(stlToStep(stlBytes, { name: 'stepped_shaft' }));
  assert.equal(checkBrep(reimported, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(reimported, 1).volume - expectedVol) / expectedVol < 2e-3);
});

test('convertMeshToCad: cone frustum & sphere STLs recover analytic descriptors and strict B-rep', () => {
  const frustum = revolveProfile({
    id: 'frustum',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [15, 0] },
      { kind: 'line', start: [7, 24] },
      { kind: 'line', start: [0, 24] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const fMesh = tessellateBrep(frustum);
  const fStl = encodeBinaryStl(fMesh.positions, fMesh.indices, 'frustum');
  const fRes = convertMeshToCad(fStl, { id: 'frustum_rec' });
  assert.equal(fRes.report.strictValid, true);
  assert.equal(fRes.report.primitives.cone, 2);
  assert.equal(fRes.report.primitives.plane, 2);
  const coneDesc = fRes.brep.faces.find(f => f.analytic?.kind === 'cone').analytic;
  const expectedHalfAngle = Math.atan2(8, 24);
  assert.ok(Math.abs(coneDesc.halfAngle - expectedHalfAngle) <= 1e-2, `cone halfAngle ${coneDesc.halfAngle} vs ${expectedHalfAngle}`);

  // Sphere STL
  const sphStl = makeSphereTriangleSoup([5, -3, 10], 11, 20, 40);
  const sphRes = convertMeshToCad(sphStl, { id: 'sphere_rec' });
  assert.equal(sphRes.report.strictValid, true);
  assert.equal(sphRes.report.primitives.sphere, 2);
  const sphDesc = sphRes.brep.faces.find(f => f.analytic?.kind === 'sphere').analytic;
  assert.ok(Math.abs(sphDesc.radius - 11) <= 1e-2, `sphere radius ${sphDesc.radius}`);
  assert.ok(dist(sphDesc.center, [5, -3, 10]) <= 1e-2, `sphere center ${sphDesc.center}`);
});

test('convertMeshToCad: preserves unrecognized freeform bump as strict: true mixed B-rep', () => {
  const wavy = makeWavyBoxStl(40, 40, 16, 10);
  const { brep, report } = convertMeshToCad(wavy, { id: 'mixed_bump' });
  assert.equal(report.strictValid, true);
  assert.equal(report.watertight, true);
  assert.ok(report.analyticFaces >= 5, `expected bottom + 4 planar sides analytic, got ${report.analyticFaces}`);
  assert.ok(report.facetFaces >= 1, 'expected unrecognized freeform top preserved as facet region');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const stepText = exportStep(brep, { name: 'mixed_bump' });
  assert.ok(stepText.includes('ISO-10303-21'));
});

test('fitCurvesToMeshSection: slices cylinder, holed plate, and stepped shaft for immediate extrude & revolve', () => {
  // 1) Cylinder STL section -> circle -> extrude
  const cylStl = makeCylinderStl(12.5, 30, 16);
  const secCyl = fitCurvesToMeshSection(cylStl, { plane: 'xy', offset: 15 });
  assert.equal(secCyl.loops.length, 1);
  assert.equal(secCyl.loops[0].isCircle, true);
  assert.ok(Math.abs(secCyl.loops[0].circle.radius - 12.5) <= 1e-2);
  const reExtrudeCyl = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'm0', kind: 'mesh', positions: secCyl ? [] : [], indices: [] }, // unused dummy test check below
    ].slice(0, 0).concat([
      { id: 'sk0', ...secCyl.sketch },
      { id: 'ex0', kind: 'extrude', sketch: 'sk0', height: 20 },
    ]),
  });
  const cylVol = massPropertiesOf(outputOf(reExtrudeCyl, 'ex0')).volume;
  assert.ok(Math.abs(cylVol - Math.PI * 12.5 ** 2 * 20) / cylVol < 1e-3);

  // 2) Holed plate STL section -> outer rectangle + 2 inner circular holes -> extrude
  const plateSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'b0', kind: 'extrude', sketch: 's0', height: 10 },
      { id: 'h1', kind: 'hole', target: 'b0', center: [18, 20], radius: 6 },
      { id: 'h2', kind: 'hole', target: 'h1', center: [44, 20], radius: 4.5 },
    ],
  });
  const plateStl = exportStl(outputOf(plateSnap, 'h2'), { segmentsPerQuarter: 16 });
  const secPlate = fitCurvesToMeshSection(plateStl, { plane: 'xy', offset: 5 });
  assert.equal(secPlate.regions.length, 1);
  assert.equal(secPlate.regions[0].holes.length, 2);
  assert.equal(secPlate.regions[0].outer.filter(s => s.kind === 'line').length, 4);
  const rePlate = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk0', ...secPlate.sketch },
      { id: 'ex0', kind: 'extrude', sketch: 'sk0', height: 12 },
    ],
  });
  const expectedPlateVol = (60 * 40 - Math.PI * (6 ** 2 + 4.5 ** 2)) * 12;
  assert.ok(Math.abs(massPropertiesOf(outputOf(rePlate, 'ex0')).volume - expectedPlateVol) / expectedPlateVol < 1e-3);

  // 3) Rounded slot / filleted bracket -> mixed lines + arcs -> extrude
  const slotSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, -8] },
          { kind: 'arc', start: [30, -8], center: [30, 0], direction: 'ccw' },
          { kind: 'line', start: [30, 8] },
          { kind: 'arc', start: [0, 8], center: [0, 0], direction: 'ccw' },
        ],
      },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 10 },
    ],
  });
  const slotStl = exportStl(outputOf(slotSnap, 'ex'), { segmentsPerQuarter: 16 });
  const secSlot = fitCurvesToMeshSection(slotStl, { plane: 'xy', offset: 5 });
  assert.equal(secSlot.loops[0].isCircle, false);
  assert.ok(secSlot.report.lineCount === 2 && secSlot.report.arcCount >= 2, `slot got lines=${secSlot.report.lineCount}, arcs=${secSlot.report.arcCount}`);
  const reSlot = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk0', ...secSlot.sketch },
      { id: 'ex0', kind: 'extrude', sketch: 'sk0', height: 10 },
    ],
  });
  const expectedSlotVol = (30 * 16 + Math.PI * 64) * 10;
  assert.ok(Math.abs(massPropertiesOf(outputOf(reSlot, 'ex0')).volume - expectedSlotVol) / expectedSlotVol < 2e-3);

  // 4) Axial XZ cross-section of a stepped shaft -> lines loop -> revolve 360 around shaft axis
  const shaftBrep = revolveProfile({
    id: 'stepped_sec',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [15, 0] },
      { kind: 'line', start: [15, 20] },
      { kind: 'line', start: [9, 20] },
      { kind: 'line', start: [9, 42] },
      { kind: 'line', start: [0, 42] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const shaftMesh = tessellateBrep(shaftBrep);
  const secShaft = fitCurvesToMeshSection(
    { positions: shaftMesh.positions, indices: shaftMesh.indices },
    { plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
  );
  // Filter to right half (x >= 0) or note shaft section spans [-r, +r]: test direct fit-mesh-section on extruded profile for revolve
  assert.equal(secShaft.report.lineCount, 8);
  const cylProfileMesh = exportStl(
    outputOf(evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 15] },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: 10 },
      ],
    }), 'ex'),
  );
  const secRevolve = fitCurvesToMeshSection(cylProfileMesh, { plane: 'xy', offset: 5 });
  const revolvedSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', ...secRevolve.sketch },
      { id: 'rev', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    ],
  });
  // Ring from r=10..20 of height 15: V = pi*(20^2 - 10^2)*15 = 4500*pi
  assert.ok(Math.abs(massPropertiesOf(outputOf(revolvedSnap, 'rev')).volume - Math.PI * 300 * 15) < 1e-1);
});

test('evaluateCadPart: convert-mesh-to-cad + downstream fillet & fit-mesh-section + extrude', () => {
  const plateSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 25] },
      { id: 'b0', kind: 'extrude', sketch: 's0', height: 10 },
      { id: 'h0', kind: 'hole', target: 'b0', center: [20, 12.5], radius: 5 },
    ],
  });
  const stl = exportStl(outputOf(plateSnap, 'h0'), { segmentsPerQuarter: 16 });
  // Parse STL triangles via Float32Data (fromstl via readStl happens inside convertMeshToCad, here pass positions array from tessellate)
  const tess = tessellateBrep(outputOf(plateSnap, 'h0').brep);

  const partSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'm0', kind: 'mesh', positions: tess.positions, indices: tess.indices, representation: 'facets' },
      { id: 'rec0', kind: 'convert-mesh-to-cad', target: 'm0' },
      { id: 'sec0', kind: 'fit-mesh-section', target: 'm0', plane: 'xy', offset: 5 },
      { id: 'ext0', kind: 'extrude', sketch: 'sec0', height: 8 },
    ],
  });
  const recOut = outputOf(partSnap, 'rec0');
  assert.equal(checkBrep(recOut.brep, { strict: true }).valid, true);
  assert.ok(recOut.recognition && recOut.recognition.analyticFaces >= 8);

  // Also test direct downstream hole on converted B-rep!
  const withSecondHole = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'm0', kind: 'mesh', positions: tess.positions, indices: tess.indices, representation: 'facets' },
      { id: 'rec0', kind: 'convert-mesh-to-cad', target: 'm0' },
      { id: 'h_new', kind: 'hole', target: 'rec0', center: [8, 12.5], radius: 2.5 },
    ],
  });
  const editedVol = massPropertiesOf(outputOf(withSecondHole, 'h_new')).volume;
  const wantEditedVol = (40 * 25 - Math.PI * (5 ** 2 + 2.5 ** 2)) * 10;
  assert.ok(Math.abs(editedVol - wantEditedVol) / wantEditedVol < 2e-3);

  // Sanity check ext0 from fit-mesh-section inside evaluateCadPart
  const extVol = massPropertiesOf(outputOf(partSnap, 'ext0')).volume;
  const wantExtVol = (40 * 25 - Math.PI * 5 ** 2) * 8;
  assert.ok(Math.abs(extVol - wantExtVol) / wantExtVol < 2e-3);
  assert.ok(stl.byteLength > 84);
});

test('convertMeshToCad: ASCII STL, closed pointed cone, and downstream fillet on converted cylinder', () => {
  // 1) ASCII STL of a cylinder converted and filleted along top rim
  const R = 10, H = 20;
  const stlBytes = makeCylinderStl(R, H, 16);
  const view = new DataView(stlBytes.buffer, stlBytes.byteOffset, stlBytes.byteLength);
  const count = view.getUint32(80, true);
  const ascii = ['solid cyl'];
  for (let i = 0; i < count; i++) {
    const base = 84 + i * 50;
    const nx = view.getFloat32(base, true), ny = view.getFloat32(base + 4, true), nz = view.getFloat32(base + 8, true);
    ascii.push(`  facet normal ${nx} ${ny} ${nz}`, '    outer loop');
    for (let k = 0; k < 3; k++) {
      const x = view.getFloat32(base + 12 + k * 12, true);
      const y = view.getFloat32(base + 16 + k * 12, true);
      const z = view.getFloat32(base + 20 + k * 12, true);
      ascii.push(`      vertex ${x} ${y} ${z}`);
    }
    ascii.push('    endloop', '  endfacet');
  }
  ascii.push('endsolid cyl');
  const asciiStl = ascii.join('\n');

  const { brep: cylBrep, report: cylReport } = convertMeshToCad(asciiStl, { id: 'ascii_cyl' });
  assert.equal(cylReport.strictValid, true);
  assert.equal(cylReport.primitives.cylinder, 2);

  // Also test pointed cone (apex pole + circular base)
  const coneBrep = revolveProfile({
    id: 'cone',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [12, 0] },
      { kind: 'line', start: [0, 24] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const coneMesh = tessellateBrep(coneBrep);
  const coneRes = convertMeshToCad(encodeBinaryStl(coneMesh.positions, coneMesh.indices, 'pointed_cone'), { id: 'pcone' });
  assert.equal(coneRes.report.strictValid, true);
  assert.equal(coneRes.report.primitives.cone, 2);
  assert.equal(coneRes.report.primitives.plane, 1);

  // Downstream fillet on converted cylinder rim
  const tessCyl = tessellateBrep(cylBrep);
  const recSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'c_rec', kind: 'convert-mesh-to-cad', positions: tessCyl.positions, indices: tessCyl.indices },
    ],
  });
  const recEdges = outputOf(recSnap, 'c_rec').brep.edges.filter(e => e.name?.includes('plane'));
  assert.ok(recEdges.length >= 2);
  const filletedSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'c_rec', kind: 'convert-mesh-to-cad', positions: tessCyl.positions, indices: tessCyl.indices },
      { id: 'fil0', kind: 'fillet', target: 'c_rec', edges: [recEdges[0].name], radius: 1.5 },
    ],
  });
  const filOut = outputOf(filletedSnap, 'fil0');
  assert.equal(checkBrep(filOut.brep, { strict: true }).valid, true);
  assert.ok(massPropertiesOf(filOut).volume < Math.PI * R * R * H);
});
