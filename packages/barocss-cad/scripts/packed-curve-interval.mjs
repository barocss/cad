import assert from 'node:assert/strict';
import {
  CurveIntervalExtractionDiagnosticCode, CurveIntervalExtractionError, evaluateCurve,
  extractCurveInterval, validateExtractedCurveInterval,
} from '@barocss/cad';

function near(actual, expected) {
  assert.ok(Math.hypot(...actual.map((value, axis) => value - expected[axis])) < 1e-10,
    `expected [${expected}] but got [${actual}]`);
}

const corner = {
  kind: 'curve', id: 'packed_corner', degree: 2, knots: [-0, -0, -0, 2, 2, 6, 6, 6],
  controlPoints: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [2, 6, 0], [2, 12, 0]],
  weights: [1, 1, 1, 1, 1],
};
const cornerBefore = structuredClone(corner);
const cornerPoint = u => u <= 2 ? [u, 0, 0] : [2, 3 * (u - 2), 0];
for (const { id, interval, location, derivative, operations } of [
  { id: 'corner_middle', interval: [1, 5], location: 'interior', derivative: null, operations: 2 },
  { id: 'corner_from', interval: [2, 5], location: 'start-endpoint', derivative: [0, 3, 0], operations: 2 },
  { id: 'corner_to', interval: [0, 2], location: 'end-endpoint', derivative: [1, 0, 0], operations: 1 },
]) {
  const extracted = extractCurveInterval(corner, { curveId: id, interval, resultIdPrefix: 'packed_cut' });
  const start = interval[0] === 0 ? -0 : interval[0];
  assert.deepEqual(extracted.report.domain, [start, interval[1]]);
  assert.deepEqual(extracted.provenance.parameterMap, { kind: 'identity', formula: 'u=t', d1Factor: 1 });
  assert.equal(extracted.report.operationCount, operations);
  assert.equal(extracted.report.guards.length, 1);
  const [guard] = extracted.report.guards;
  assert.equal(guard.originalParameter, 2);
  assert.equal(guard.extractedParameter, 2);
  assert.equal(guard.outputLocation, location);
  assert.equal(guard.originalAtOriginalKnot.status, 'native-refused');
  if (derivative === null) {
    assert.equal(guard.extractedAtRetainedParameter.status, 'native-refused');
  } else {
    assert.equal(guard.extractedAtRetainedParameter.status, 'evaluated');
    near(guard.extractedAtRetainedParameter.value.derivative, derivative);
  }
  for (const u of [start, (start + interval[1]) / 2, 2, interval[1]]) {
    near(evaluateCurve(extracted.curve, u), cornerPoint(u));
  }
  for (const { result } of extracted.provenance.operations) {
    const { shared, parameter } = result.provenance;
    near(shared.point, cornerPoint(parameter));
    assert.deepEqual(result.lower.controlPoints[shared.lowerPoleIndex], shared.point);
    assert.deepEqual(result.upper.controlPoints[shared.upperPoleIndex], shared.point);
  }
  assert.deepEqual(validateExtractedCurveInterval(extracted), extracted.report);
}
assert.deepEqual(corner, cornerBefore);

const knots = [2, 2, 2, ...Array.from({ length: 12 }, (_, index) => index + 3), 15, 15, 15];
const linePoint = u => [2 * u - 3, 5 - u, 0];
const line = {
  kind: 'curve', id: 'packed_line', degree: 2, knots,
  // A degree-two B-spline reproduces an affine line using its Greville parameters.
  controlPoints: Array.from({ length: 15 }, (_, index) => linePoint((knots[index + 1] + knots[index + 2]) / 2)),
  weights: Array(15).fill(1),
};
const lineBefore = structuredClone(line);
const options = { curveId: 'capacity_cut', interval: [3, 15], resultIdPrefix: 'packed_cap' };
const admitted = extractCurveInterval(line, options);
assert.equal(admitted.provenance.operations.length, 1);
assert.equal(admitted.provenance.operations[0].result.refined.controlPoints.length, 16);
assert.deepEqual(admitted.report.domain, [3, 15]);
for (const u of [3, 3.5, 9.25, 15]) near(evaluateCurve(admitted.curve, u), linePoint(u));
assert.throws(() => extractCurveInterval(line, { ...options, interval: [3.5, 15] }),
  error => error instanceof CurveIntervalExtractionError
    && error.code === CurveIntervalExtractionDiagnosticCode.NATIVE_CAPACITY);
assert.deepEqual(line, lineBefore);
process.stdout.write('Packed CAD curve interval: C0 refusal vs one-sided D1, shared cut lineage, signed-zero domain, and 16/17-pole staging boundary passed\n');
