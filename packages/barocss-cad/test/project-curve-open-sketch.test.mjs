// Issue #1998: Project Curve onto Surface supports open sketches (polygon/loop openChain and curve openCurves)
// without crashing on an empty outer loop.
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf } from '../dist/index.js';

function cylinderBase() {
  return [
    { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
    { id: 'cyl', kind: 'extrude', sketch: 'c0', height: 24 },
  ];
}

test('#1998 project-curve projects an open polygon sketch onto a cylindrical face without crashing', () => {
  const part = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...cylinderBase(),
      {
        id: 'skOpen',
        kind: 'sketch',
        profile: 'polygon',
        closed: false,
        points: [[-5, 6], [0, 12], [5, 18]],
        plane: { origin: [0, -15, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      },
      {
        id: 'proj',
        kind: 'project-curve',
        target: 'cyl',
        faces: ['cyl.side0'],
        sketch: 'skOpen',
        mode: 'along-direction',
        direction: [0, 1, 0],
      },
    ],
  };

  const result = evaluateCadPart(part);
  const projected = result.curves?.find(c => c.id === 'proj');
  assert.ok(projected && projected.curves.length >= 1, 'expected projected 3D curves on cylinder');
  assert.ok(outputOf(result, 'cyl'), 'target cylinder remains intact');
});

test('#1998 project-curve projects an open arc chain and a curve sketch onto a cylindrical face', () => {
  const arcPart = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...cylinderBase(),
      {
        id: 'skArc',
        kind: 'sketch',
        profile: 'loop',
        closed: false,
        segments: [
          { kind: 'arc', start: [-4, 12], end: [4, 12], center: [0, 12], direction: 'ccw' },
        ],
        plane: { origin: [0, -15, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      },
      {
        id: 'projArc',
        kind: 'project-curve',
        target: 'cyl',
        faces: ['cyl.side0'],
        sketch: 'skArc',
        mode: 'closest-point',
      },
    ],
  };
  const arcResult = evaluateCadPart(arcPart);
  assert.ok(arcResult.curves?.some(c => c.id === 'projArc' && c.curves.length >= 1));

  const nurbsPart = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...cylinderBase(),
      {
        id: 'skNurbs',
        kind: 'sketch',
        profile: 'curve',
        curves: [
          {
            degree: 2,
            knots: [0, 0, 0, 1, 1, 1],
            controlPoints: [[-5, -15, 6], [0, -15, 12], [5, -15, 18]],
            weights: [1, 1, 1],
          },
        ],
        plane: { origin: [0, -15, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      },
      {
        id: 'projNurbs',
        kind: 'project-curve',
        target: 'cyl',
        faces: ['cyl.side0'],
        sketch: 'skNurbs',
        mode: 'along-direction',
        direction: [0, 1, 0],
      },
    ],
  };
  const nurbsResult = evaluateCadPart(nurbsPart);
  assert.ok(nurbsResult.curves?.some(c => c.id === 'projNurbs' && c.curves.length >= 1));
});
