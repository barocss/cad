import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Brep } from '@barocss/cad';
import { checkAssemblyInterference } from '@barocss/cad/assembly';
import { brepsFor, evaluatePart } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { solveAssembly } from '../src/assembly/mates';
import { tablesFor } from '../src/assembly/faces';
import { mjcfOfDoc, treeOfDoc, urdfOfDoc } from '../src/chat/robot';
import { forwardKinematics } from '../src/robot/fk';
import { readRobot } from '../src/robot/joints';
import { checkPath, duration, timedPathOf } from '../src/robot/motion';
import { readUrdf } from '../src/robot/urdfCheck';
import { readMjcf } from '../src/robot/mjcfCheck';
import { buildRoboticsArmStudioDoc, ROBOT_POSE_PRESETS } from '../src/app/roboticsUrdfIkStress';
import type { StudioDoc } from '../src/engine/doc';

const DIR = resolve(resolve(import.meta.dirname, '..'), 'samples/robots');
const index = (): { id: string; title: string; file: string; kind?: 'serial' | 'parallel' }[] =>
  JSON.parse(readFileSync(join(DIR, 'index.json'), 'utf8'));

function boundsOfBrep(brep: Brep) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const v of brep.vertices) {
    const [x, y, z] = v.point;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return {
    min: [minX, minY, minZ] as [number, number, number],
    max: [maxX, maxY, maxZ] as [number, number, number],
  };
}

function checkSolvedAssemblyZeroInterference(id: string, doc: StudioDoc) {
  const baseEval = evaluatePart(doc, 1);
  assert.ok(baseEval.ok, `${id}: base evaluation ok`);
  const solved = solveAssembly(doc.instances ?? [], doc.mates ?? [], tablesFor(doc), doc.instances ?? []);
  assert.equal(solved.pending, false, `${id}: solveAssembly must not be pending`);
  assert.deepEqual(solved.problems, [], `${id}: solveAssembly problems`);
  const solvedDoc: StudioDoc = { ...doc, instances: solved.instances };
  const placed = brepsFor(solvedDoc);
  assert.ok(!('error' in placed), `${id}: brepsFor ok`);
  const resolvedBodies = placed.breps.map((brep: Brep, i: number) => ({
    id: `${placed.prefixes[i] || 'base/'}${i}`,
    brep,
    bounds: boundsOfBrep(brep),
  }));
  const summary = checkAssemblyInterference({
    assembly: { format: 'barocss-cad-assembly', version: 1, units: 'mm', parts: [], mates: [] } as never,
    resolvedBodies: resolvedBodies as never,
    transforms: new Map(),
    residuals: [],
    converged: true,
    iterations: 0,
  } as never);
  assert.equal(
    summary.interferingPairCount,
    0,
    `${id}: expected 0 initial interferences, got ${summary.interferingPairCount} (${summary.totalInterferenceVolumeMm3.toFixed(2)} mm^3)`,
  );
  assert.equal(summary.totalInterferenceVolumeMm3, 0, `${id}: total interference volume must be 0`);
  return { solvedDoc, baseEval, resolvedBodies };
}

test('#4409 (ASM-02): all 9 official robot assemblies solve cleanly with 0 initial interference and valid URDF/MJCF', async () => {
  const evaluate = async (d: StudioDoc) => evaluatePart(d, 1);

  // 1..10: All 10 official robot sample assemblies (8 serial/planar + 2 parallel in samples/robots/*.bcad)
  const list = index();
  assert.equal(list.length, 10, '10 official sample robots in index.json (8 serial/planar + 2 parallel)');
  for (const entry of list) {
    const read = readStudioDoc(readFileSync(join(DIR, entry.file), 'utf8'));
    assert.ok('doc' in read, `${entry.id}: readStudioDoc`);
    const { solvedDoc, baseEval } = checkSolvedAssemblyZeroInterference(entry.id, read.doc);
    if (entry.kind === 'parallel') {
      assert.ok(readRobot(solvedDoc.robot).parallel, `${entry.id}: parallel mechanism spec present`);
      continue;
    }
    const tree = await treeOfDoc(solvedDoc, baseEval.bodies, evaluate);
    assert.deepEqual(tree.problems, [], `${entry.id}: joint tree problems`);

    const mjcf = await mjcfOfDoc(solvedDoc, baseEval.bodies, evaluate, entry.id);
    assert.ok('ok' in mjcf && mjcf.ok, `${entry.id}: mjcfOfDoc ok`);
    assert.deepEqual(
      readMjcf(mjcf.xml, new Set(mjcf.files.map((f) => f.path))).issues,
      [],
      `${entry.id}: readMjcf issues`,
    );

    if (entry.id !== 'four-bar') {
      const urdf = await urdfOfDoc(solvedDoc, baseEval.bodies, evaluate, entry.id);
      assert.ok('ok' in urdf && urdf.ok, `${entry.id}: urdfOfDoc ok`);
      assert.deepEqual(
        readUrdf(urdf.urdf, new Set(urdf.files.map((f) => f.path))).issues,
        [],
        `${entry.id}: readUrdf issues`,
      );
    }
  }

  // 9: 6-DOF Industrial Robot Arm fixture (buildRoboticsArmStudioDoc)
  const armDoc = buildRoboticsArmStudioDoc(ROBOT_POSE_PRESETS[0]);
  const { solvedDoc, baseEval, resolvedBodies } = checkSolvedAssemblyZeroInterference('industrial-6dof', armDoc);
  assert.equal(resolvedBodies.length, 7, '6-DOF industrial robot has 7 link solids');

  const tree = await treeOfDoc(solvedDoc, baseEval.bodies, evaluate);
  assert.deepEqual(tree.problems, [], 'industrial-6dof joint tree problems');
  assert.deepEqual(
    tree.joints.map((j) => [j.key, j.type]),
    [
      ['base~link1', 'revolute'],
      ['link1~link2', 'revolute'],
      ['link2~link3', 'revolute'],
      ['link3~link4', 'revolute'],
      ['link4~link5', 'revolute'],
      ['link5~tcp', 'revolute'],
    ],
    'industrial-6dof has 6 revolute joints',
  );

  // Verify FK pose evaluation across all 6 axes
  const fk = forwardKinematics(tree, {
    'base~link1': 0.3,
    'link1~link2': -0.4,
    'link2~link3': 0.6,
    'link3~link4': 0.2,
    'link4~link5': 0.35,
    'link5~tcp': -0.25,
  });
  assert.equal(fk.motions.size, 7, 'FK computes world pose for all 7 links');

  // Verify demo motion is valid on the 6-DOF tree
  const motions = readRobot(solvedDoc.robot).motions ?? [];
  assert.ok(motions.length >= 1, 'industrial-6dof has demo motion');
  const timed = timedPathOf(tree, motions[0].path);
  assert.deepEqual(checkPath(tree, timed), [], 'industrial-6dof demo motion valid');
  assert.ok(duration(timed) > 0, 'industrial-6dof demo motion duration > 0');

  // Verify URDF & MJCF export and structural readback
  const urdf = await urdfOfDoc(solvedDoc, baseEval.bodies, evaluate, 'industrial-6dof');
  assert.ok('ok' in urdf && urdf.ok, 'industrial-6dof urdfOfDoc ok');
  assert.deepEqual(
    readUrdf(urdf.urdf, new Set(urdf.files.map((f) => f.path))).issues,
    [],
    'industrial-6dof readUrdf issues',
  );

  const mjcf = await mjcfOfDoc(solvedDoc, baseEval.bodies, evaluate, 'industrial-6dof');
  assert.ok('ok' in mjcf && mjcf.ok, 'industrial-6dof mjcfOfDoc ok');
  assert.deepEqual(
    readMjcf(mjcf.xml, new Set(mjcf.files.map((f) => f.path))).issues,
    [],
    'industrial-6dof readMjcf issues',
  );
});
