import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, sewBreps, unstitchSurfaceSheet } from '@barocss/cad';
import { compressionSpring } from '@barocss/cad-parts';
import { rectanglePart, type StudioDoc } from '../src/engine/doc';
import { addMate } from '../src/assembly/edit';
import { tablesFor } from '../src/assembly/faces';
import { jointTree, type RobotSettings } from '../src/robot/joints';
import { forwardKinematics } from '../src/robot/fk';

test('#4210: compressionSpring unstitchSurfaceSheet -> sewBreps restores exact watertight solid', () => {
  const spr = compressionSpring({
    wireDiameter: 2,
    meanDiameter: 16,
    activeCoils: 6,
    freeLength: 30,
  }).brep;
  assert.equal(checkBrep(spr).valid, true);
  const origVol = brepMassProperties(spr, 1).volume;

  const unstitched = unstitchSurfaceSheet({ brep: spr, faceIds: [spr.faces[0].id] });
  const sewn = sewBreps({ breps: unstitched.breps });
  const chk = checkBrep(sewn, { strict: true });
  assert.equal(chk.valid, true, `sewn compressionSpring strict check failed: ${chk.issues.join('; ')}`);
  assert.equal(sewn.faces.length, spr.faces.length);
  assert.equal(sewn.shells.length, 1);
  assert.equal(sewn.shells[0].closed, true);

  const sewnVol = brepMassProperties(sewn, 1).volume;
  assert.ok(
    Math.abs(sewnVol - origVol) / origVol < 1e-9,
    `expected volume ${origVol}, got ${sewnVol}`,
  );
});

test('#4411 (ASM-08): grounded base instance + free child cylindrical mate decomposes into 2-axis chain with limits & FK', () => {
  const doc0: StudioDoc = {
    ...rectanglePart(10, 10, 2),
    instances: [
      { id: 'g', name: 'GroundedBase', doc: rectanglePart(20, 20, 5), position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
      { id: 'p', name: 'SliderRotor', doc: rectanglePart(10, 10, 3), position: [12, 5, 8], rotation: [0, 0, 45] },
    ],
  };
  const added = addMate(doc0, {
    kind: 'cylindrical',
    a: { part: 'g', face: 'origin:xy', at: { offset: [10, 10, 5] } },
    b: { part: 'p', face: 'origin:xy', at: { offset: [0, 0, 0] } },
  });
  assert.deepEqual(added.problems, []);

  const settings: RobotSettings = {
    version: 1,
    joints: {
      'g~p#0': { lower: -20, upper: 40, effort: 50, velocity: 100 },
      'g~p#1': { lower: -90, upper: 90, effort: 20000, velocity: 180 },
    },
  };
  const tree = jointTree({
    instances: added.doc.instances!,
    mates: added.doc.mates!,
    tables: tablesFor(added.doc),
    settings,
  });
  assert.ok(
    !tree.problems.some(p => p.code === 'MOTION_UNSUPPORTED'),
    `unexpected MOTION_UNSUPPORTED: ${JSON.stringify(tree.problems)}`,
  );
  const jSlide = tree.joints.find(j => j.key === 'g~p#0');
  const jTurn = tree.joints.find(j => j.key === 'g~p#1');
  assert.ok(jSlide && jSlide.type === 'prismatic', 'cylindrical #0 should be prismatic');
  assert.ok(jTurn && jTurn.type === 'revolute', 'cylindrical #1 with limits should be revolute');
  assert.deepEqual(jSlide.limit, { lower: -20, upper: 40, effort: 50, velocity: 100 });
  assert.ok(jTurn.limit && Math.abs(jTurn.limit.lower! + Math.PI / 2) < 1e-9);
  assert.ok(jTurn.limit && Math.abs(jTurn.limit.upper! - Math.PI / 2) < 1e-9);
  assert.ok(jTurn.limit && Math.abs(jTurn.limit.effort! - 20) < 1e-9);
  assert.ok(jTurn.limit && Math.abs(jTurn.limit.velocity! - Math.PI) < 1e-9);

  // Verify FK evaluates cleanly within limits and reports outOfLimits outside bounds
  const fkIn = forwardKinematics(tree, { 'g~p#0': 15, 'g~p#1': 0.5 });
  assert.deepEqual(fkIn.outOfLimits, []);
  assert.ok(fkIn.motions.has('p'));

  const fkOut = forwardKinematics(tree, { 'g~p#0': 80, 'g~p#1': 3.0 });
  assert.ok(fkOut.outOfLimits.includes('g~p#0'));
  assert.ok(fkOut.outOfLimits.includes('g~p#1'));
});

test('#4411 (ASM-08): grounded base instance + free child universal mate decomposes into 2R chain; both-grounded still refuses', () => {
  const doc0: StudioDoc = {
    ...rectanglePart(10, 10, 2),
    instances: [
      { id: 'g', name: 'GroundedBase', doc: rectanglePart(20, 20, 5), position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
      { id: 'p', name: 'GimbalArm', doc: rectanglePart(10, 10, 3), position: [8, 20, 30], rotation: [30, 0, 0] },
    ],
  };
  const added = addMate(doc0, {
    kind: 'universal',
    a: { part: 'g', face: 'origin:xy', at: { offset: [10, 20, 30] } },
    b: { part: 'p', face: 'origin:xy', at: { offset: [2, 0, 0] } },
  });
  assert.deepEqual(added.problems, []);

  const settings: RobotSettings = {
    version: 1,
    joints: {
      'g~p#0': { lower: -60, upper: 60, effort: 10000, velocity: 180 },
      'g~p#1': { lower: -30, upper: 30, effort: 10000, velocity: 180 },
    },
  };
  const tree = jointTree({
    instances: added.doc.instances!,
    mates: added.doc.mates!,
    tables: tablesFor(added.doc),
    settings,
  });
  assert.ok(
    !tree.problems.some(p => p.code === 'MOTION_UNSUPPORTED'),
    `unexpected MOTION_UNSUPPORTED: ${JSON.stringify(tree.problems)}`,
  );
  const j0 = tree.joints.find(j => j.key === 'g~p#0');
  const j1 = tree.joints.find(j => j.key === 'g~p#1');
  assert.ok(j0 && j0.type === 'revolute');
  assert.ok(j1 && j1.type === 'revolute');
  assert.equal(tree.links.filter(l => l.part === null).length, 1);

  const fkIn = forwardKinematics(tree, { 'g~p#0': 0.4, 'g~p#1': -0.25 });
  assert.deepEqual(fkIn.outOfLimits, []);
  assert.ok(fkIn.motions.has('p'));

  // Control: if BOTH g and p are grounded, universal mate MUST still refuse with MOTION_UNSUPPORTED
  const bothGrounded: StudioDoc = {
    ...added.doc,
    instances: added.doc.instances!.map(i => ({ ...i, grounded: true })),
  };
  const refused = jointTree({
    instances: bothGrounded.instances!,
    mates: bothGrounded.mates!,
    tables: tablesFor(bothGrounded),
    settings,
  });
  assert.ok(refused.problems.some(p => p.code === 'MOTION_UNSUPPORTED'));
});
