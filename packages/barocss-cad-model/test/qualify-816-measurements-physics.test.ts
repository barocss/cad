import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  brepEnclosingBounds,
  brepMassProperties,
  convertCadDocumentPoint,
  createCadDocument,
  createCadGeometryReference,
  evaluateCadAssembly,
  evaluateCurveD1,
  evaluateSurfaceD1,
  exportStep,
  extractSurfaceBoundary,
  parseCadDocument,
  queryCadAssemblyInstancePoint,
  queryCadDocumentBounds,
  queryCadDocumentCurveArcLength,
  queryCadDocumentPoint,
  queryCadDocumentSurfaceArea,
  readNativeSIInertia,
  type Curve,
  type Point,
  type Surface,
} from '@barocss/cad';
import { MATERIALS } from '../src/doc/materials';
import { cylinderPart, emptyDoc, rectanglePart, withNode } from '../src/engine/doc';
import { evaluateDoc, partBreps, placeBody, type BodyResult } from '../src/engine/evaluate';
import { bodyMesh } from '../src/engine/mesh';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { bodyBounds, nativeBoundsOf } from '../src/engine/bounds';
import { measureBetween, measureItem } from '../src/app/measure';
import { bodyMass, inertiaAbout, massGOf } from '../src/app/mass';
import { withLook } from '../src/app/bodies';
import {
  bodyIdentityProvenance,
  bodyUnitProvenance,
  densityGPerCm3ToKgPerM3,
  inertiaGmm2ToKgM2,
  massGToKg,
  referenceUnitProvenance,
} from '../src/app/unitProvenance';
import { ellipseShape } from '../src/sketch/ellipse';
import { profileOf } from '../src/sketch/loops';

const near = (a: number, b: number, relTol = 1e-6, absTol = 1e-9): boolean =>
  Math.abs(a - b) <= Math.max(absTol, relTol * Math.max(1, Math.abs(b)));

const nearVec3 = (a: readonly number[], b: readonly number[], relTol = 1e-6, absTol = 1e-9) => {
  assert.equal(a.length, 3);
  for (let i = 0; i < 3; i++) assert.ok(near(a[i], b[i], relTol, absTol), `axis ${i}: got ${a[i]}, expected ${b[i]}`);
};

const nearMat3 = (a: readonly (readonly number[])[], b: readonly (readonly number[])[], relTol = 1e-6, absTol = 1e-9) => {
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    assert.ok(near(a[r][c], b[r][c], relTol, absTol), `[${r}][${c}]: got ${a[r][c]}, expected ${b[r][c]}`);
  }
};

/** Independent Cox-de Boor NURBS curve evaluation (zero CAD math reuse) + central-difference verification. */
function independentNurbsCurvePoint(curve: Curve, t: number): Point {
  const n = curve.controlPoints.length - 1;
  const p = curve.degree;
  const U = curve.knots;
  let span = p;
  if (t >= U[n + 1]) span = n;
  else if (t > U[p]) {
    let low = p, high = n + 1, mid = (low + high) >> 1;
    while (t < U[mid] || t >= U[mid + 1]) {
      if (t < U[mid]) high = mid; else low = mid;
      mid = (low + high) >> 1;
    }
    span = mid;
  }
  const N = Array(p + 1).fill(0);
  const left = Array(p + 1).fill(0), right = Array(p + 1).fill(0);
  N[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = t - U[span + 1 - j];
    right[j] = U[span + j] - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom === 0 ? 0 : N[r] / denom;
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }
  let wx = 0, wy = 0, wz = 0, wsum = 0;
  for (let i = 0; i <= p; i++) {
    const idx = span - p + i;
    const wi = curve.weights[idx] * N[i];
    wx += wi * curve.controlPoints[idx][0];
    wy += wi * curve.controlPoints[idx][1];
    wz += wi * curve.controlPoints[idx][2];
    wsum += wi;
  }
  return [wx / wsum, wy / wsum, wz / wsum];
}

function independentNurbsSurfacePoint(surface: Surface, u: number, v: number): Point {
  const n = surface.controlPoints.length - 1, m = surface.controlPoints[0].length - 1;
  const basisAt = (kCount: number, deg: number, knots: readonly number[], x: number) => {
    let span = deg;
    if (x >= knots[kCount + 1]) span = kCount;
    else if (x > knots[deg]) {
      let lo = deg, hi = kCount + 1, mid = (lo + hi) >> 1;
      while (x < knots[mid] || x >= knots[mid + 1]) {
        if (x < knots[mid]) hi = mid; else lo = mid;
        mid = (lo + hi) >> 1;
      }
      span = mid;
    }
    const N = Array(deg + 1).fill(0), left = Array(deg + 1).fill(0), right = Array(deg + 1).fill(0);
    N[0] = 1;
    for (let j = 1; j <= deg; j++) {
      left[j] = x - knots[span + 1 - j];
      right[j] = knots[span + j] - x;
      let saved = 0;
      for (let r = 0; r < j; r++) {
        const temp = N[r] / (right[r + 1] + left[j - r]);
        N[r] = saved + right[r + 1] * temp;
        saved = left[j - r] * temp;
      }
      N[j] = saved;
    }
    return { span, N };
  };
  const bu = basisAt(n, surface.degreeU, surface.knotsU, u);
  const bv = basisAt(m, surface.degreeV, surface.knotsV, v);
  let wx = 0, wy = 0, wz = 0, wsum = 0;
  for (let i = 0; i <= surface.degreeU; i++) {
    const ui = bu.span - surface.degreeU + i;
    for (let j = 0; j <= surface.degreeV; j++) {
      const vj = bv.span - surface.degreeV + j;
      const w = surface.weights[ui][vj] * bu.N[i] * bv.N[j];
      const pt = surface.controlPoints[ui][vj];
      wx += w * pt[0]; wy += w * pt[1]; wz += w * pt[2]; wsum += w;
    }
  }
  return [wx / wsum, wy / wsum, wz / wsum];
}

function compositeSimpson(fn: (x: number) => number, a: number, b: number, intervals = 512): number {
  const h = (b - a) / intervals;
  let sum = fn(a) + fn(b);
  for (let i = 1; i < intervals; i++) sum += (i % 2 === 1 ? 4 : 2) * fn(a + i * h);
  return sum * (h / 3);
}

test('816: independent analytical verification of distance, angle, radius, bounds, area, volume, centre, mass, density & inertia across solid fixtures', () => {
  // Body 1: 40x24x15 mm Steel block
  const steelMat = MATERIALS.find(m => m.id === 'steel')!;
  const boxDoc = withLook(rectanglePart(40, 24, 15), { key: 'b1' } as never, { material: 'steel', name: 'Steel Block' });
  const boxEval = evaluateDoc(boxDoc, 1);
  assert.ok(boxEval.ok);
  const boxBody = boxEval.bodies[0];
  const boxArea = 2 * (40 * 24 + 40 * 15 + 24 * 15);
  const boxVol = 40 * 24 * 15;
  const boxMassG = boxVol * steelMat.density / 1000;
  const boxIxx = (boxMassG / 12) * (24 * 24 + 15 * 15);
  const boxIyy = (boxMassG / 12) * (40 * 40 + 15 * 15);
  const boxIzz = (boxMassG / 12) * (40 * 40 + 24 * 24);

  assert.equal(boxBody.boundsBasis, 'native');
  assert.deepEqual(bodyBounds(boxBody), { min: [0, 0, 0], max: [40, 24, 15], basis: 'native' });
  assert.ok(near(boxBody.area!, boxArea, 1e-12));
  assert.equal(boxBody.areaBasis, 'exact');
  assert.ok(near(boxBody.volume!, boxVol, 1e-12));
  nearVec3(boxBody.centroid!, [20, 12, 7.5], 1e-12);

  const boxProps = bodyMass(boxBody, steelMat.density)!;
  assert.ok(near(boxProps.mass, boxMassG, 1e-12));
  nearMat3(boxProps.inertia, [[boxIxx, 0, 0], [0, boxIyy, 0], [0, 0, boxIzz]], 1e-12);
  const originInertia = inertiaAbout(boxProps.inertia, boxProps.mass, boxProps.centroid, [0, 0, 0]);
  const c = [20, 12, 7.5], cc = c[0] ** 2 + c[1] ** 2 + c[2] ** 2;
  nearMat3(originInertia, [
    [boxIxx + boxMassG * (cc - c[0] * c[0]), -boxMassG * c[0] * c[1], -boxMassG * c[0] * c[2]],
    [-boxMassG * c[1] * c[0], boxIyy + boxMassG * (cc - c[1] * c[1]), -boxMassG * c[1] * c[2]],
    [-boxMassG * c[2] * c[0], -boxMassG * c[2] * c[1], boxIzz + boxMassG * (cc - c[2] * c[2])],
  ], 1e-12);
  // SI equivalence check: 1 g = 1e-3 kg, 1 g·mm² = 1e-9 kg·m²
  assert.ok(near(massGToKg(boxProps.mass), boxVol * 1e-9 * densityGPerCm3ToKgPerM3(steelMat.density), 1e-12));
  const siInertia = inertiaGmm2ToKgM2(boxProps.inertia);
  assert.ok(near(siInertia[0][0], (massGOf(boxVol, steelMat.density) * 1e-3 / 12) * (0.024 ** 2 + 0.015 ** 2), 1e-12, 1e-18));

  // Verify distances & angles between parallel/perpendicular planar faces on the steel block
  const mesh = boxBody.mesh;
  const top = mesh.faces.findIndex(f => f.normal[2] > 0.99);
  const bottom = mesh.faces.findIndex(f => f.normal[2] < -0.99);
  const right = mesh.faces.findIndex(f => f.normal[0] > 0.99);
  const left = mesh.faces.findIndex(f => f.normal[0] < -0.99);
  const zGap = measureBetween(mesh, { body: 0, face: top }, mesh, { body: 0, face: bottom });
  assert.ok(near(zGap.distance, 15, 1e-5) && near(zGap.normalDistance!, 15, 1e-5) && near(zGap.angle!, 0, 1e-6, 1e-6));
  const xGap = measureBetween(mesh, { body: 0, face: right }, mesh, { body: 0, face: left });
  assert.ok(near(xGap.distance, 40, 1e-5) && near(xGap.normalDistance!, 40, 1e-5));
  const ortho = measureBetween(mesh, { body: 0, face: top }, mesh, { body: 0, face: right });
  assert.ok(near(ortho.distance, 0, 1e-9, 1e-7) && near(ortho.angle!, 90, 1e-5));

  // Body 2: 22.5deg Z-rotated Cylinder R=12 mm, H=30 mm in Brass — coarse q=1 mesh vertices sit at 22.5+90k deg (max |x|=12*cos(22.5)=11.087 < 12), while nativeBounds remain exact [-12, 12]
  const brass = MATERIALS.find(m => m.id === 'brass') ?? MATERIALS[2];
  const rotatedCylDoc = withLook(
    withNode(cylinderPart(12, 30), { kind: 'rotate', parent: { node: 1, side: 'solid' }, axis: 'z', angle: 22.5 }),
    { key: 'b1' } as never,
    { material: brass.id, name: 'Brass Boss' },
  );
  const cylBreps = partBreps(rotatedCylDoc);
  const cylFine = evaluateDoc(rotatedCylDoc, 8);
  assert.ok(cylFine.ok);
  const fineBody = cylFine.bodies[0];
  const coarseMesh = bodyMesh(cylBreps[0].brep, 1, 1);
  const coarseBody = { ...fineBody, mesh: coarseMesh, boundsBasis: 'native' as const, nativeBounds: brepEnclosingBounds(cylBreps[0].brep) };
  // Coarse display mesh undershoots +/-12 mm due to 22.5-degree chord vertices (min[0] ~ -11.087), while native bounds remain exact +/-12 mm
  assert.ok(coarseMesh.bounds.min[0] > -11.5 || coarseMesh.bounds.max[0] < 11.5, `coarse bounds ${JSON.stringify(coarseMesh.bounds)}`);
  nearVec3(bodyBounds(coarseBody).min, [-12, -12, 0], 1e-9);
  nearVec3(bodyBounds(coarseBody).max, [12, 12, 30], 1e-9);
  assert.equal(bodyBounds(coarseBody).basis, 'native');

  const cylVol = Math.PI * 144 * 30;
  const cylArea = 2 * Math.PI * 144 + 2 * Math.PI * 12 * 30;
  const cylMassG = cylVol * brass.density / 1000;
  assert.ok(near(fineBody.volume!, cylVol, 1e-7));
  assert.ok(near(fineBody.area!, cylArea, 1e-7));
  assert.equal(fineBody.areaBasis, 'exact');
  nearVec3(fineBody.centroid!, [0, 0, 15], 1e-9);
  const cylProps = bodyMass(fineBody, brass.density)!;
  assert.ok(near(cylProps.mass, cylMassG, 1e-7));
  const expectedCylIxx = (cylMassG / 12) * (3 * 144 + 900);
  const expectedCylIzz = (cylMassG / 2) * 144;
  nearMat3(cylProps.inertia, [[expectedCylIxx, 0, 0], [0, expectedCylIxx, 0], [0, 0, expectedCylIzz]], 1e-6);

  const rimIdx = fineBody.mesh.edges.findIndex(e => e.nativeCircle);
  assert.ok(rimIdx >= 0);
  const rimMeasured = measureItem(fineBody.mesh, { body: 0, edge: rimIdx });
  assert.equal(rimMeasured.label, 'Arc');
  assert.equal(rimMeasured.lengthBasis, 'native');
  assert.ok(near(rimMeasured.radius!, 12, 1e-9));
  assert.ok(near(rimMeasured.length!, 2 * Math.PI * 12, 1e-7));

  // Verify non-axisymmetric holed fixture: 60x40x10 mm plate with R=6 mm hole at (25, 20)
  const holeDoc = withNode(
    rectanglePart(60, 40, 10),
    { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [25, 20], radius: 6 },
  );
  const holeEval = evaluateDoc(holeDoc, 1);
  assert.ok(holeEval.ok);
  const holeBody = holeEval.bodies[0];
  const plateVol = 60 * 40 * 10 - Math.PI * 36 * 10;
  const expectedXc = (60 * 40 * 10 * 30 - Math.PI * 36 * 10 * 25) / plateVol;
  assert.ok(near(holeBody.volume!, plateVol, 1e-6));
  nearVec3(holeBody.centroid!, [expectedXc, 20, 5], 1e-6);
  const boreFace = holeBody.mesh.faces.findIndex(f => f.kind === 'curved');
  assert.ok(boreFace >= 0 && near(holeBody.mesh.faces[boreFace].radius!, 6, 1e-6));
  // Native SI inertia provenance from @barocss/cad (closed-form solid box vs boolean-difference holed plate)
  const boxBrep = partBreps(boxDoc)[0].brep;
  const boxNativeSI = readNativeSIInertia(brepMassProperties(boxBrep, steelMat.density));
  assert.equal(boxNativeSI.ok, true);
  if (boxNativeSI.ok) {
    assert.equal(boxNativeSI.density, steelMat.density);
    nearMat3(boxNativeSI.inertia, siInertia, 1e-12, 1e-18);
  }
  const holeBrep = partBreps(holeDoc)[0].brep;
  const holeNativeSI = readNativeSIInertia(brepMassProperties(holeBrep, steelMat.density));
  assert.equal(holeNativeSI.ok, true);
  if (holeNativeSI.ok) {
    assert.equal(holeNativeSI.density, steelMat.density);
    const mP = 60 * 40 * 10 * steelMat.density / 1000;
    const mH = Math.PI * 36 * 10 * steelMat.density / 1000;
    const dxP = 30 - expectedXc, dxH = 25 - expectedXc;
    const ixx = (mP / 12) * (40 * 40 + 10 * 10) - (mH / 12) * (3 * 36 + 100);
    const iyy = ((mP / 12) * (60 * 60 + 10 * 10) + mP * dxP * dxP) - ((mH / 12) * (3 * 36 + 100) + mH * dxH * dxH);
    const izz = ((mP / 12) * (60 * 60 + 40 * 40) + mP * dxP * dxP) - ((mH / 2) * 36 + mH * dxH * dxH);
    nearMat3(holeNativeSI.inertia, inertiaGmm2ToKgM2([[ixx, 0, 0], [0, iyy, 0], [0, 0, izz]]), 1e-6, 1e-18);
  }
});

test('816: measureItem uses nativeLength on coarse q=1 ellipse arcs and general curved edges instead of chord sum', () => {
  const shape = ellipseShape({ center: [0, 0], rx: 20, ry: 10, angle: 0 });
  const profile = profileOf([{ ...shape, ids: shape.points.map((_, i) => `e${i}`) }]);
  assert.ok('node' in profile);
  const doc = withNode(withNode(emptyDoc(), profile.node), { kind: 'extrude', sketch: 0, height: 8 });
  const [{ brep }] = partBreps(doc);
  const coarse = bodyMesh(brep, 1, 1);
  const fine = bodyMesh(brep, 1, 16);

  // Sum native arc lengths of top elliptical loop edges at coarse q=1 and fine q=16; compare to independent Simpson integral of ellipse perimeter
  const topPerimeterNative = (m: typeof coarse) => m.edges
    .filter(e => !e.straight && Math.abs(e.a[2] - 8) < 1e-6 && Math.abs(e.b[2] - 8) < 1e-6)
    .reduce((sum, e) => {
      const it = measureItem(m, { body: 0, edge: e.index });
      assert.equal(it.lengthBasis, 'native');
      return sum + (it.length ?? 0);
    }, 0);

  const coarseLen = topPerimeterNative(coarse);
  const fineLen = topPerimeterNative(fine);
  const independentPerimeter = compositeSimpson(theta => Math.hypot(-20 * Math.sin(theta), 10 * Math.cos(theta)), 0, 2 * Math.PI, 2048);
  assert.ok(near(coarseLen, fineLen, 1e-10), `coarse (${coarseLen}) vs fine (${fineLen})`);
  // 4-arc circular approximation of 20x10 ellipse matches exact ellipse perimeter closely (~0.2%), proving quality invariance
  assert.ok(Math.abs(coarseLen - independentPerimeter) / independentPerimeter < 0.005);

  // Synthetic non-circular S-curve edge (4 non-cocircular vertices) with nativeLength vs chord fallback
  const curveEdge = { ...fine.edges[0], index: 0, straight: false, nativeCircle: undefined, nativeLength: 42.125 };
  const curveMesh = {
    ...fine,
    edges: [curveEdge, ...fine.edges.slice(1)],
    edgeLines: Float64Array.from([0, 0, 0, 10, 0, 0, 10, 0, 0, 20, 5, 0, 20, 5, 0, 30, -3, 0]),
    edgeOfSegment: Float32Array.from([0, 0, 0, 0, 0, 0]),
  };
  assert.deepEqual(measureItem(curveMesh, { body: 0, edge: 0 }), {
    label: 'Curve',
    length: 42.125,
    lengthBasis: 'native',
  });
  const noNative = { ...curveMesh, edges: [{ ...curveEdge, nativeLength: undefined }, ...curveMesh.edges.slice(1)] };
  const fallback = measureItem(noNative, { body: 0, edge: 0 });
  assert.equal(fallback.label, 'Curve');
  assert.equal(fallback.lengthBasis, 'display mesh');
  assert.ok(near(fallback.length!, 10 + Math.hypot(10, 5) + Math.hypot(10, -8), 1e-12));
});

test('816: rigid placement preserves exact nativeBounds for 90-degree orthogonal moves and honestly marks oblique rotations as display mesh', () => {
  const cyl = evaluateDoc(cylinderPart(10, 20), 4);
  assert.ok(cyl.ok);
  const base = cyl.bodies[0];
  // Rotate 90 degrees about X (Y -> Z, Z -> -Y) and translate [100, -50, 25]
  const rotX90 = [1, 0, 0, 0, 0, -1, 0, 1, 0];
  const orthoPlaced = placeBody(base, rotX90, [100, -50, 25]);
  assert.equal(orthoPlaced.boundsBasis, 'native');
  nearVec3(bodyBounds(orthoPlaced).min, [90, -70, 15], 1e-9);
  nearVec3(bodyBounds(orthoPlaced).max, [110, -50, 35], 1e-9);
  assert.equal(nativeBoundsOf([base, orthoPlaced]).basis, 'native');

  // Oblique 30-degree rotation must drop nativeBounds so an AABB is not inflated by sqrt
  const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
  const rotZ30 = [c, -s, 0, s, c, 0, 0, 0, 1];
  const oblique = placeBody(base, rotZ30, [0, 0, 0]);
  assert.equal(oblique.boundsBasis, 'display mesh');
  assert.equal(bodyBounds(oblique).basis, 'display mesh');
  // Inertia trace invariant preserved across rigid placement
  const trBefore = base.inertia![0][0] + base.inertia![1][1] + base.inertia![2][2];
  const trAfter = oblique.inertia![0][0] + oblique.inertia![1][1] + oblique.inertia![2][2];
  assert.ok(near(trBefore, trAfter, 1e-12));
});

test('816: source/applied units, material/unresolved provenance, and Reference + body identity survive Save & fresh .bcad Open', async () => {
  // Build an inch-scaled STEP import + parametric pocket + STL mesh body + unresolved material + locked inch STEP Reference
  const [{ brep }] = partBreps(rectanglePart(2, 1, 0.5)); // "2 x 1 x 0.5" raw STEP in inches -> 50.8 x 25.4 x 12.7 mm
  const stepMm = exportStep(brep);

  // Construct clean StudioDoc with inch STEP import + scale(25.4), explicit material, plus an STL cm body and locked STEP Reference
  const inchStep = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('inch fixture'),'2;1');\nFILE_NAME('inch.step','2026-01-01T00:00:00',('u'),('o'),'x','x','x');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n#10=(CONVERSION_BASED_UNIT('INCH',#11)LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT($,.METRE.));\nENDSEC;\nEND-ISO-10303-21;\n";

  let doc = withNode(emptyDoc(), { kind: 'import', name: 'FixtureStep', step: stepMm });
  // Check stepLengthUnit on pure standard inch STEP statement
  const inchRefStep = "ISO-10303-21;\nDATA;\n#1=(LENGTH_UNIT()NAMED_UNIT(*)CONVERSION_BASED_UNIT('INCH',#2));\nENDSEC;\nEND-ISO-10303-21;";

  // Part doc with two bodies (Steel parametric boss + imported STEP + CM mesh) and locked inch Reference + Datum + Keepout
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 1, height: 10 });
  const meshNodeDoc = withNode(doc, { kind: 'mesh', name: 'ScannedFixture', unit: 'cm', positions: [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10], indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3], representation: 'facets' });
  const evalBefore = evaluateDoc(meshNodeDoc, 1);
  assert.ok(evalBefore.ok, !evalBefore.ok ? JSON.stringify(evalBefore.error) : '');
  const [importBody, bossBody, stlBody] = evalBefore.bodies;
  assert.ok(importBody && bossBody && stlBody);

  // Assign Steel to importBody, unresolved ID to stlBody, Keepout & Reference in doc
  let signedDoc = withLook(meshNodeDoc, importBody, { material: 'steel', name: 'Imported Steel Block' });
  signedDoc = withLook(signedDoc, bossBody, { material: 'al6061', name: 'Alu Boss' });
  signedDoc = withLook(signedDoc, stlBody, { material: 'custom-unlisted-inconel', name: 'CM Mesh Fixture' });
  signedDoc = {
    ...signedDoc,
    references: {
      version: 1,
      references: [{
        id: 'ref-fixture-1',
        name: 'Inch Inspection Fixture',
        source: { step: inchRefStep },
        at: { position: [10, 20, 0], rotation: [0, 0, 0] },
      }],
      datums: [{ id: 'dat-1', name: 'Base Datum', kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }],
      keepouts: [{ id: 'ko-1', name: 'Probe Clearance', frame: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }, shape: { kind: 'box', size: [20, 20, 10] }, clearance: 2 }],
    },
  };

  // Verify unit provenance before Save
  assert.equal(bodyUnitProvenance(signedDoc, bossBody).summary, 'mm (MMGS)');
  const stlUnits = bodyUnitProvenance(signedDoc, stlBody);
  assert.equal(stlUnits.sourceUnit, 'cm');
  assert.equal(stlUnits.appliedUnit, 'mm');
  assert.equal(stlUnits.conversionFactor, 10);
  assert.equal(stlUnits.summary, 'cm ×10 → mm');

  const refProv = referenceUnitProvenance(signedDoc.references!.references[0]);
  assert.equal(refProv.sourceUnit, 'inches');
  assert.equal(refProv.appliedUnit, 'mm');
  assert.equal(refProv.conversionFactor, 25.4);
  assert.equal(refProv.summary, 'inches ×25.4 → mm');

  // Verify unresolved material identity stays unresolved
  const stlIdProv = bodyIdentityProvenance(signedDoc, stlBody, 'al6061');
  assert.equal(stlIdProv.material.ownership, 'unresolved');
  assert.equal(stlIdProv.material.unresolved, 'custom-unlisted-inconel');
  assert.equal(stlIdProv.material.densityGPerCm3, null);

  // Verify inch STEP import + scale provenance cleanly
  const inchDoc = withNode(
    withNode(emptyDoc(), { kind: 'import', name: 'InchBlock', step: inchStep }),
    { kind: 'scale', parent: { node: 0, side: 'solid' }, factor: 25.4, pivot: [0, 0, 0] },
  );
  const inchProvenance = bodyUnitProvenance(inchDoc, { ...bossBody, key: 'b2', ref: { node: 1, side: 'solid' } });
  assert.equal(inchProvenance.sourceUnit, 'inches');
  assert.equal(inchProvenance.appliedUnit, 'mm');
  assert.equal(inchProvenance.conversionFactor, 25.4);
  assert.equal(inchProvenance.scaledToApplied, true);
  assert.equal(inchProvenance.summary, 'inches ×25.4 → mm');

  // Save .bcad container & simulate Fresh Open (zero shared object references)
  const savedBytes = encodeStudioFile(signedDoc);
  const reopened = await readStudioFile(savedBytes);
  assert.ok('doc' in reopened, JSON.stringify(reopened));
  const reopenedEval = evaluateDoc(reopened.doc, 1);
  assert.ok(reopenedEval.ok);

  assert.equal(reopened.doc.references?.references[0].id, 'ref-fixture-1');
  assert.equal(reopened.doc.references?.datums[0].id, 'dat-1');
  assert.equal(reopened.doc.references?.keepouts[0].id, 'ko-1');
  assert.deepEqual(referenceUnitProvenance(reopened.doc.references!.references[0]), refProv);

  const beforeBodies: readonly BodyResult[] = evalBefore.bodies;
  const afterBodies: readonly BodyResult[] = reopenedEval.bodies;
  for (let i = 0; i < beforeBodies.length; i++) {
    const beforeB: BodyResult = beforeBodies[i];
    const afterB: BodyResult = afterBodies[i];
    assert.equal(afterB.key, beforeB.key);
    assert.deepEqual(afterB.ref, beforeB.ref);
    assert.equal(afterB.area, beforeB.area);
    assert.equal(afterB.areaBasis, beforeB.areaBasis);
    assert.equal(afterB.volume, beforeB.volume);
    assert.deepEqual(bodyBounds(afterB), bodyBounds(beforeB));
    assert.deepEqual(afterB.centroid, beforeB.centroid);
    assert.deepEqual(afterB.inertia, beforeB.inertia);
    assert.deepEqual(bodyIdentityProvenance(reopened.doc, afterB, 'al6061'), bodyIdentityProvenance(signedDoc, beforeB, 'al6061'));
  }
});

test('816: native query #282 supported scope verified against independent Cox-de Boor, finite difference & quadrature oracles', () => {
  const wire = readFileSync(resolve(import.meta.dirname, '../../barocss-cad-interop/examples/document-gpu-v2.cad-document.json'), 'utf8');
  const parsed = parseCadDocument(wire);
  const rebuilt = createCadDocument(parsed.document);
  assert.deepEqual(rebuilt.document, parsed.document);

  const curveRef = createCadGeometryReference(rebuilt, { bodyId: 'body_0_curve' }).reference;
  const surfaceRef = createCadGeometryReference(rebuilt, { bodyId: 'body_0_surface' }).reference;

  // 1. queryCadDocumentPoint & convertCadDocumentPoint vs independent Cox-de Boor
  const curveQ = queryCadDocumentPoint(rebuilt, curveRef, { kind: 'curve', parameter: 2.5 });
  const curveModel = rebuilt.compiledAssets[0].model;
  const nativeCurve = curveModel.objects.find(o => o.id === 'guide_path_native') as Curve;
  const expectedCurvePt = independentNurbsCurvePoint(nativeCurve, 2.5);
  nearVec3(curveQ.pointMM, expectedCurvePt, 1e-12);

  const convertedM = convertCadDocumentPoint(rebuilt, curveQ, {
    targetFrameId: 'y_up_meters',
    axisMap: 'x-z-minus-y',
    targetLengthUnit: 'm',
  });
  nearVec3(convertedM.convertedPoint, [expectedCurvePt[0] * 0.001, expectedCurvePt[2] * 0.001, -expectedCurvePt[1] * 0.001], 1e-12);

  // 2. evaluateCurveD1 & C0 knot guard refusal & evaluateSurfaceD1 & extractSurfaceBoundary
  const d1 = evaluateCurveD1(nativeCurve, 2.5);
  nearVec3(d1.point, expectedCurvePt, 1e-12);
  const h = 1e-6;
  const cd = [0, 1, 2].map(k => (independentNurbsCurvePoint(nativeCurve, 2.5 + h)[k] - independentNurbsCurvePoint(nativeCurve, 2.5 - h)[k]) / (2 * h));
  nearVec3(d1.derivative, cd, 1e-7);
  // C0 double knot at t=1 must natively refuse derivative evaluation
  assert.throws(() => evaluateCurveD1(nativeCurve, 1));

  const nativeSurf = curveModel.objects.find(o => o.id === 'support_patch_native') as Surface;
  const sd1 = evaluateSurfaceD1(nativeSurf, 1.5, 1.5);
  nearVec3(sd1.point, independentNurbsSurfacePoint(nativeSurf, 1.5, 1.5), 1e-12);
  for (const boundary of ['v-min', 'u-max', 'v-max', 'u-min'] as const) {
    const bCurve = extractSurfaceBoundary(nativeSurf, { boundary, id: `b_${boundary}` });
    const mid = boundary === 'v-min' || boundary === 'v-max' ? 1.5 : 1.5;
    const bPt = evaluateCurveD1(bCurve, mid).point;
    const [u, v] = boundary === 'v-min' ? [1.5, 0]
      : boundary === 'v-max' ? [5 + -2 - 1.5, 3]
        : boundary === 'u-max' ? [5, 1.5]
          : [-2, 3 + 0 - 1.5];
    nearVec3(bPt, independentNurbsSurfacePoint(nativeSurf, u, v), 1e-11);
  }

  // 3. queryCadDocumentBounds & queryCadDocumentCurveArcLength & queryCadDocumentSurfaceArea vs independent numerical integrals
  const curveBounds = queryCadDocumentBounds(rebuilt, curveRef);
  const poles = nativeCurve.controlPoints;
  for (let axis = 0; axis < 3; axis++) {
    assert.equal(curveBounds.boundsMM.min[axis], Math.min(...poles.map(p => p[axis])));
    assert.equal(curveBounds.boundsMM.max[axis], Math.max(...poles.map(p => p[axis])));
  }

  const arcLen = queryCadDocumentCurveArcLength(rebuilt, curveRef, {
    interval: [1.0, 7.0],
    absoluteToleranceMM: 1e-7,
    relativeTolerance: 1e-9,
    maximumEvaluations: 4096,
    maximumSubdivisions: 128,
    maximumDepth: 12,
  });
  const speed = (t: number) => {
    const eps = 1e-6;
    const a = t + eps > 7 ? independentNurbsCurvePoint(nativeCurve, 7) : independentNurbsCurvePoint(nativeCurve, t + eps);
    const b = t - eps < 1 ? independentNurbsCurvePoint(nativeCurve, 1) : independentNurbsCurvePoint(nativeCurve, t - eps);
    const dt = (t + eps > 7 ? 7 : t + eps) - (t - eps < 1 ? 1 : t - eps);
    return Math.hypot((a[0] - b[0]) / dt, (a[1] - b[1]) / dt, (a[2] - b[2]) / dt);
  };
  const indepArcLen = compositeSimpson(speed, 1.0, 7.0, 1024);
  assert.ok(near(arcLen.estimatedLengthMM, indepArcLen, 1e-6), `arcLen ${arcLen.estimatedLengthMM} vs ${indepArcLen}`);

  const surfArea = queryCadDocumentSurfaceArea(rebuilt, surfaceRef, {
    region: null,
    absoluteToleranceMM2: 1e-6,
    relativeTolerance: 1e-8,
    maximumEvaluations: 16384,
    maximumSubdivisions: 64,
    maximumDepth: 8,
  });
  const indepSurfArea = compositeSimpson(u => compositeSimpson(v => {
    const eps = 1e-6;
    const pu1 = independentNurbsSurfacePoint(nativeSurf, Math.min(5, u + eps), v);
    const pu0 = independentNurbsSurfacePoint(nativeSurf, Math.max(-2, u - eps), v);
    const duDen = Math.min(5, u + eps) - Math.max(-2, u - eps);
    const pv1 = independentNurbsSurfacePoint(nativeSurf, u, Math.min(3, v + eps));
    const pv0 = independentNurbsSurfacePoint(nativeSurf, u, Math.max(0, v - eps));
    const dvDen = Math.min(3, v + eps) - Math.max(0, v - eps);
    const du = [(pu1[0] - pu0[0]) / duDen, (pu1[1] - pu0[1]) / duDen, (pu1[2] - pu0[2]) / duDen];
    const dv = [(pv1[0] - pv0[0]) / dvDen, (pv1[1] - pv0[1]) / dvDen, (pv1[2] - pv0[2]) / dvDen];
    const cx = du[1] * dv[2] - du[2] * dv[1], cy = du[2] * dv[0] - du[0] * dv[2], cz = du[0] * dv[1] - du[1] * dv[0];
    return Math.hypot(cx, cy, cz);
  }, 0, 3, 64), -2, 5, 64);
  assert.ok(near(surfArea.areaEstimateMM2, indepSurfArea, 1e-5), `surfArea ${surfArea.areaEstimateMM2} vs ${indepSurfArea}`);

  // 4. evaluateCadAssembly & queryCadAssemblyInstancePoint (hierarchical transforms)
  const assembly = evaluateCadAssembly({
    schema: 'barocss-cad-assembly',
    version: 0,
    assemblyId: 'assy_816',
    revision: 1,
    lengthUnit: 'mm',
    rotationUnit: 'deg',
    frame: 'assembly-space-xyz',
    parts: [parsed.document],
    instances: [
      { id: 'root_mount', parentId: null, reference: surfaceRef, placement: { translationMM: [100, 0, 0], rotationDegreesXYZ: [0, 0, 90] } },
      { id: 'child_patch', parentId: 'root_mount', reference: surfaceRef, placement: { translationMM: [0, 20, 5], rotationDegreesXYZ: [0, 0, 0] } },
    ],
  });
  const instPt = queryCadAssemblyInstancePoint(assembly, {
    assemblyId: 'assy_816',
    assemblyRevision: 1,
    instanceId: 'child_patch',
    reference: surfaceRef,
    query: { kind: 'surface', u: 1.5, v: 1.5 },
  });
  // Local (lx, ly, lz) + child [0, 20, 5] then rotated +90deg Z & translated +[100, 0, 0]:
  // [100 - (ly + 20), lx + 0, lz + 5]
  const localPt = independentNurbsSurfacePoint(nativeSurf, 1.5, 1.5);
  nearVec3(instPt.assemblyPointMM, [100 - (localPt[1] + 20), localPt[0], localPt[2] + 5], 1e-11);
});
