import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, brepMassProperties } from '../dist/index.js';

function buildLShapeDoc(distance) {
  const baseDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'polygon',
        points: [[0, 0], [40, 0], [40, 15], [15, 15], [15, 40], [0, 40]],
      },
      { id: 'extrude1', kind: 'extrude', sketch: 'sk', height: 12 },
    ],
  };
  const base = evaluateCadPart(baseDoc).outputs.at(-1).brep;
  const allEdges = base.edges.map(e => e.name).filter(Boolean);
  return {
    baseVolume: brepMassProperties(base, 1).volume,
    doc: {
      ...baseDoc,
      features: [
        ...baseDoc.features,
        { id: 'chamfer1', kind: 'chamfer', target: 'extrude1', edges: allEdges, distance },
      ],
    },
  };
}

test('all-edge chamfer succeeds on concave L-shape extrusion across distances (#4213)', () => {
  let prevVolume = Infinity;
  for (const d of [0.2, 0.5, 1.0, 1.5]) {
    const { baseVolume, doc } = buildLShapeDoc(d);
    const res = evaluateCadPart(doc);
    assert.equal(res.outputs.length, 1);
    const brep = res.outputs[0].brep;
    const report = checkBrep(brep);
    assert.equal(report.valid, true, `expected valid B-rep at d=${d}, got: ${JSON.stringify(report.issues)}`);
    assert.deepEqual(report.issues, [], `expected no B-rep issues at d=${d}`);
    const vol = brepMassProperties(brep, 1).volume;
    assert.ok(vol > 0 && vol < baseVolume, `expected volume < ${baseVolume} at d=${d}, got ${vol}`);
    assert.ok(vol < prevVolume, `expected strictly decreasing volume at d=${d}: ${vol} vs ${prevVolume}`);
    prevVolume = vol;
  }
});
