import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePolygonMedialAxis2D,
  generateMillingToolpath,
} from '../src/index.ts';

test('#4530 computePolygonMedialAxis2D rejects extreme sampleSpacingMM immediately with RangeError', () => {
  const square = [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 100],
  ];
  assert.throws(
    () => computePolygonMedialAxis2D(square, [], { sampleSpacingMM: 1e-6 }),
    RangeError,
  );
  assert.throws(
    () => computePolygonMedialAxis2D(square, [], { sampleSpacingMM: 0 }),
    RangeError,
  );
  assert.throws(
    () => computePolygonMedialAxis2D(square, [], { sampleSpacingMM: -1 }),
    RangeError,
  );
  assert.throws(
    () => computePolygonMedialAxis2D(square, [], { sampleSpacingMM: Number.NaN }),
    RangeError,
  );

  // Normal spacing still succeeds cleanly
  const ok = computePolygonMedialAxis2D(square, [], { sampleSpacingMM: 5 });
  assert.ok(ok.nodes.length > 0);
});

test('#4529 generateMillingToolpath rejects extreme stepdownMM/stepoverMM immediately with RangeError', () => {
  const boundary = [
    [0, 0],
    [50, 0],
    [50, 50],
    [0, 50],
  ];

  // Path A: tiny stepdownMM -> too many Z levels
  assert.throws(
    () =>
      generateMillingToolpath({
        kind: 'pocket',
        boundary,
        topZMM: 10,
        bottomZMM: 0,
        stepdownMM: 1e-6,
        tool: { diameterMM: 6 },
      }),
    RangeError,
  );

  // Path B: tiny stepoverMM -> too many pocket scanlines
  assert.throws(
    () =>
      generateMillingToolpath({
        kind: 'pocket',
        boundary,
        topZMM: 10,
        bottomZMM: 5,
        stepdownMM: 5,
        stepoverMM: 1e-6,
        tool: { diameterMM: 6 },
      }),
    RangeError,
  );

  // Combined Z-level * scanline work budget guard
  assert.throws(
    () =>
      generateMillingToolpath({
        kind: 'pocket',
        boundary,
        topZMM: 10,
        bottomZMM: 0,
        stepdownMM: 0.01,
        stepoverMM: 0.01,
        tool: { diameterMM: 6 },
      }),
    RangeError,
  );

  // Non-positive stepdown/stepover rejected
  assert.throws(
    () =>
      generateMillingToolpath({
        kind: 'pocket',
        boundary,
        topZMM: 10,
        bottomZMM: 0,
        stepdownMM: 0,
        tool: { diameterMM: 6 },
      }),
    RangeError,
  );
  assert.throws(
    () =>
      generateMillingToolpath({
        kind: 'pocket',
        boundary,
        topZMM: 10,
        bottomZMM: 0,
        stepdownMM: 2,
        stepoverMM: -1,
        tool: { diameterMM: 6 },
      }),
    RangeError,
  );

  // Normal milling pocket succeeds cleanly
  const ok = generateMillingToolpath({
    kind: 'pocket',
    boundary,
    topZMM: 10,
    bottomZMM: 0,
    stepdownMM: 2.5,
    stepoverMM: 2.5,
    tool: { diameterMM: 6 },
  });
  assert.ok(ok.moves.length > 0);
});
