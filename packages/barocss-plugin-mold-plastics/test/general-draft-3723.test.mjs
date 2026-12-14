import test from 'node:test';
import assert from 'node:assert/strict';
import { extrudeProfileWithHoles } from '@barocss/cad';
import { draftFromPartingLine } from '../src/index.ts';

function sideFaceNames(brep) {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vertById = new Map(brep.vertices.map(v => [v.id, v]));
  let zMin = Infinity;
  let zMax = -Infinity;
  for (const v of brep.vertices) {
    if (v.point[2] < zMin) zMin = v.point[2];
    if (v.point[2] > zMax) zMax = v.point[2];
  }
  let botCap = null;
  const sides = [];
  for (const f of brep.faces) {
    const zs = [];
    for (const lid of f.loops) {
      for (const cid of loopById.get(lid).coedges) {
        const ed = edgeById.get(coById.get(cid).edge);
        zs.push(vertById.get(ed.vertices[0]).point[2], vertById.get(ed.vertices[1]).point[2]);
      }
    }
    const fMin = Math.min(...zs);
    const fMax = Math.max(...zs);
    if (Math.abs(fMin - zMin) < 1e-4 && Math.abs(fMax - zMin) < 1e-4) botCap = f;
    else if (!(Math.abs(fMin - zMax) < 1e-4 && Math.abs(fMax - zMax) < 1e-4)) sides.push(f.name ?? f.id);
  }
  return { botCap, sides };
}

test('#3723 plugin parity: 10x10x20 @ 10 deg monotonic miter, partial step mode, and through-hole preservation', () => {
  // 1. 10x10x20 @ 10 deg
  const box10 = extrudeProfileWithHoles({
    id: 'plug_b10',
    height: 20,
    outer: [
      { kind: 'line', start: [-5, -5] },
      { kind: 'line', start: [5, -5] },
      { kind: 'line', start: [5, 5] },
      { kind: 'line', start: [-5, 5] },
    ],
  });
  const res10 = draftFromPartingLine(box10, {
    faces: sideFaceNames(box10).sides,
    pullDirection: [0, 0, 1],
    angleDeg: 10,
    partingCoordinate: 10,
    mode: 'one-sided',
    side: 'upper',
  });
  assert.equal(res10.check.valid, true, `plugin 10 deg failed: ${res10.check.issues.join('; ')}`);
  const b = 10 - 2 * 10 * Math.tan((10 * Math.PI) / 180);
  const expectedVol = 1000 + (10 / 3) * (100 + 10 * b + b * b);
  assert.ok(Math.abs(res10.volumeAfterMM3 - expectedVol) / expectedVol < 1e-4);

  // 2. Partial step selection (1/4 and 2/4 opposite walls)
  const box40 = extrudeProfileWithHoles({
    id: 'plug_step',
    height: 20,
    outer: [
      { kind: 'line', start: [-20, -15] },
      { kind: 'line', start: [20, -15] },
      { kind: 'line', start: [20, 15] },
      { kind: 'line', start: [-20, 15] },
    ],
  });
  const s40 = sideFaceNames(box40).sides;
  const resStep = draftFromPartingLine(box40, {
    faces: [s40[0], s40[2]],
    pullDirection: [0, 0, 1],
    angleDeg: 5,
    partingCoordinate: 10,
    mode: 'step',
    stepOffsetMM: 1.5,
    tangentPropagation: false,
  });
  assert.equal(resStep.check.valid, true, `plugin partial step failed: ${resStep.check.issues.join('; ')}`);
  assert.equal(resStep.stepFaceNames.length, 2);

  // 3. Through-hole preservation
  const plate = extrudeProfileWithHoles({
    id: 'plug_hole',
    height: 20,
    outer: [
      { kind: 'line', start: [-20, -15] },
      { kind: 'line', start: [20, -15] },
      { kind: 'line', start: [20, 15] },
      { kind: 'line', start: [-20, 15] },
    ],
    holes: [[{ kind: 'arc', start: [4, 0], center: [0, 0], direction: 'ccw' }]],
  });
  const { botCap } = sideFaceNames(plate);
  const loopById = new Map(plate.loops.map(l => [l.id, l]));
  const coById = new Map(plate.coedges.map(c => [c.id, c]));
  const outerEdges = new Set(loopById.get(botCap.loops.find(lid => loopById.get(lid).kind === 'outer')).coedges.map(cid => coById.get(cid).edge));
  const outerWalls = plate.faces
    .filter(f => f.id !== botCap.id && f.loops.some(lid => loopById.get(lid).coedges.some(cid => outerEdges.has(coById.get(cid).edge))))
    .map(f => f.name ?? f.id);
  const resHole = draftFromPartingLine(plate, {
    faces: outerWalls,
    pullDirection: [0, 0, 1],
    angleDeg: 8,
    partingCoordinate: 10,
    mode: 'one-sided',
    side: 'upper',
  });
  assert.equal(resHole.check.valid, true, `plugin holed plate failed: ${resHole.check.issues.join('; ')}`);
  const innerCount = resHole.brep.loops.filter(l => l.kind === 'inner').length;
  assert.equal(innerCount, 2, 'botCap + topCap must each preserve the through-hole inner loop');
});
