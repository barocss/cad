import test from 'node:test';
import assert from 'node:assert/strict';
import {
  svgToSketchCurves,
  evaluateCadPart,
  assertValidBrep,
  brepToSubdCage,
  subdivideCatmullClarkWithCreases,
  convertSubdToMinimalNurbsBrep,
  coTessellateBrepWatertight,
} from '../dist/index.js';

test('#4472: svgToSketchCurves rejects exponential <use> acyclic DAG bomb with BUDGET error instead of OOM', () => {
  let defs = '<defs><path id="p0" d="M 0 0 L 10 0 L 10 10 Z"/>';
  for (let i = 1; i <= 9; i++) {
    const target = i === 1 ? 'p0' : `g${i - 1}`;
    defs += `<g id="g${i}">` + `<use href="#${target}"/>`.repeat(10) + '</g>';
  }
  defs += '</defs>';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg">${defs}<use href="#g9"/></svg>`;
  assert.ok(svg.length < 2048);

  const t0 = performance.now();
  assert.throws(
    () => svgToSketchCurves(svg),
    (err) => err && err.code === 'BUDGET' && /maxExpandedNodes/.test(String(err.message)),
  );
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 2000, `expected fast BUDGET rejection, took ${elapsedMs.toFixed(1)}ms`);

  // Legitimate small <use> reuse continues to work cleanly.
  const validSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><defs><rect id="r" x="0" y="0" width="10" height="10"/></defs><use href="#r" x="0" y="0"/><use href="#r" x="20" y="0"/></svg>';
  const parsed = svgToSketchCurves(validSvg);
  assert.equal(parsed.curves.length, 8);
  assert.equal(parsed.loops.length, 2);
});

test('#4470: convertSubdToMinimalNurbsBrep on convex box cage tessellates watertight with 0 T-junctions and 0 degenerate triangles (levels 0 & 1)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
      { id: 'e1', kind: 'extrude', sketch: 's1', height: 30 },
    ],
  });
  const box = res.outputs[0].brep;
  const cage = brepToSubdCage(box, { spansPerFace: 2 }).cage;

  const b0 = convertSubdToMinimalNurbsBrep(cage).brep;
  assertValidBrep(b0, { strict: true });
  const v0 = coTessellateBrepWatertight(b0).verification;
  assert.equal(v0.isWatertight, true);
  assert.equal(v0.isManifold, true);
  assert.equal(v0.tJunctionCount, 0);
  assert.equal(v0.degenerateTriangleCount, 0);
  assert.equal(v0.openBoundaryEdgeCount, 0);
  assert.equal(v0.eulerCharacteristic, 2);

  const sub1 = subdivideCatmullClarkWithCreases(cage, 1);
  const b1 = convertSubdToMinimalNurbsBrep(sub1.cage || sub1).brep;
  assertValidBrep(b1, { strict: true });
  const v1 = coTessellateBrepWatertight(b1).verification;
  assert.equal(v1.isWatertight, true);
  assert.equal(v1.isManifold, true);
  assert.equal(v1.tJunctionCount, 0);
  assert.equal(v1.degenerateTriangleCount, 0);
  assert.equal(v1.openBoundaryEdgeCount, 0);
  assert.equal(v1.eulerCharacteristic, 2);
});
