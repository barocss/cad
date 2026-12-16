import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  checkBrep,
  tessellateBrep,
  facetBoolean,
  facetBrepFromTriangles,
} from '../dist/index.js';

const toFlatTriangles = (mesh) => {
  const flat = new Float64Array(mesh.indices.length * 3);
  for (let i = 0; i < mesh.indices.length; i++) {
    const vi = mesh.indices[i] * 3;
    flat[i * 3] = mesh.positions[vi];
    flat[i * 3 + 1] = mesh.positions[vi + 1];
    flat[i * 3 + 2] = mesh.positions[vi + 2];
  }
  return flat;
};

test('#4308: facetBoolean on faceted torus and cone frustum with analytic box keeps strict edge tolerances across union/difference/intersection', () => {
  const torus360 = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 's1',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] },
        profile: 'circle',
        center: [20, 0],
        radius: 5,
      },
      { id: 'r1', kind: 'revolve', sketch: 's1', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    ],
  }).outputs[0].brep;

  const fTorus = facetBrepFromTriangles(toFlatTriangles(tessellateBrep(torus360, { segmentsPerQuarter: 6 })));
  assert.equal(checkBrep(fTorus, { strict: true }).valid, true);

  const torusBox = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 's',
        kind: 'sketch',
        plane: { origin: [0, 0, -15], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [0, -15],
        max: [30, 15],
      },
      { id: 'e', kind: 'extrude', sketch: 's', height: 30 },
    ],
  }).outputs.at(-1).brep;

  for (const op of ['union', 'difference', 'intersection']) {
    const res = facetBoolean(fTorus, torusBox, op, { id: `torus_${op}` });
    const chk = checkBrep(res, { strict: true });
    assert.equal(chk.valid, true, `torus ${op} strict failed: ${chk.issues.join('; ')}`);
    assert.ok(res.faces.length >= 4, `torus ${op} expected non-empty faces`);
  }

  const cone = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 's1',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [10, 0] },
          { kind: 'line', start: [2, 20] },
          { kind: 'line', start: [0, 20] },
        ],
      },
      { id: 'r1', kind: 'revolve', sketch: 's1', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    ],
  }).outputs.at(-1).brep;

  const fCone = facetBrepFromTriangles(toFlatTriangles(tessellateBrep(cone, { angularDeflection: 0.25 })));
  assert.equal(checkBrep(fCone, { strict: true }).valid, true);

  const coneBox = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 's',
        kind: 'sketch',
        plane: { origin: [0, 0, 4], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [0, -6],
        max: [12, 6],
      },
      { id: 'e', kind: 'extrude', sketch: 's', height: 12 },
    ],
  }).outputs.at(-1).brep;

  for (const op of ['union', 'difference', 'intersection']) {
    const res = facetBoolean(fCone, coneBox, op, { id: `cone_${op}` });
    const chk = checkBrep(res, { strict: true });
    assert.equal(chk.valid, true, `cone ${op} strict failed: ${chk.issues.join('; ')}`);
    assert.ok(res.faces.length >= 4, `cone ${op} expected non-empty faces`);
  }
});
