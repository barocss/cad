import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepEnclosingBounds,
  evaluateCadPart,
  exportStep,
  exportStepVerified,
  extrudeProfileWithHoles,
  importStep,
} from '../dist/index.js';

function makeTorus(majorRadius = 18, minorRadius = 6) {
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 's',
        kind: 'sketch',
        profile: 'circle',
        center: [majorRadius, 0],
        radius: minorRadius,
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      },
      {
        id: 't',
        kind: 'revolve',
        sketch: 's',
        axis: { origin: [0, 0], direction: 'y' },
        angle: 360,
      },
    ],
  };
  const evalRes = evaluateCadPart(doc);
  return evalRes.outputs.find(o => o.id === 't' || o.featureId === 't')?.brep ?? evalRes.brep;
}

function makeHalfSpaceCutter(yCut) {
  return extrudeProfileWithHoles({
    id: `cutter-${yCut}`,
    outer: [
      { kind: 'line', start: [-40, yCut] },
      { kind: 'line', start: [40, yCut] },
      { kind: 'line', start: [40, 40] },
      { kind: 'line', start: [-40, 40] },
    ],
    from: -20,
    height: 40,
  });
}

test('#4993 brepEnclosingBounds does not leak past planar trim cut on reimported NURBS torus and passes exportStepVerified', () => {
  const torus = makeTorus(18, 6);

  for (const yCut of [15, 12.5, 12.01]) {
    const cutter = makeHalfSpaceCutter(yCut);
    const trimmed = booleanAnalytic(torus, cutter, 'difference');

    const origBounds = brepEnclosingBounds(trimmed);
    assert.ok(
      Math.abs(origBounds.max[1] - yCut) <= 1e-5,
      `yCut=${yCut}: expected original maxY=${yCut} ± 1e-5, got ${origBounds.max[1]}`,
    );

    const stepText = exportStep(trimmed);
    const reimported = importStep(stepText);
    const reimpBounds = brepEnclosingBounds(reimported);
    assert.ok(
      Math.abs(reimpBounds.max[1] - yCut) <= 1e-5,
      `yCut=${yCut}: expected reimported maxY=${yCut} ± 1e-5, got ${reimpBounds.max[1]}`,
    );

    // Ensure non-trimmed extrema of the torus remain accurately enclosed (minY = -24, minX = -24, maxX = 24, minZ = -6, maxZ = 6).
    assert.ok(Math.abs(reimpBounds.min[1] - (-24)) <= 1e-4, `yCut=${yCut}: minY=${reimpBounds.min[1]}`);
    assert.ok(Math.abs(reimpBounds.min[0] - (-24)) <= 1e-4, `yCut=${yCut}: minX=${reimpBounds.min[0]}`);
    assert.ok(Math.abs(reimpBounds.max[0] - 24) <= 1e-4, `yCut=${yCut}: maxX=${reimpBounds.max[0]}`);
    assert.ok(Math.abs(reimpBounds.min[2] - (-6)) <= 1e-4, `yCut=${yCut}: minZ=${reimpBounds.min[2]}`);
    assert.ok(Math.abs(reimpBounds.max[2] - 6) <= 1e-4, `yCut=${yCut}: maxZ=${reimpBounds.max[2]}`);

    const verified = exportStepVerified(trimmed, { name: `trimmed-torus-${yCut}` });
    assert.ok(verified.text.includes('ISO-10303-21'), `yCut=${yCut}: expected valid STEP output`);
  }
});
