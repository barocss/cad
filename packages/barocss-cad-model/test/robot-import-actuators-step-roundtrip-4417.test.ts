import test from 'node:test';
import { brepMassProperties } from '@barocss/cad';
import assert from 'node:assert/strict';
import {
  cylinderPart,
  emptyDoc,
  rectanglePart,
  withNode,
  type StudioDoc,
} from '../src/engine/doc';
import { evaluateDoc, exportStudioStep } from '../src/engine/evaluate';
import {
  addMate,
  addPart,
  computeAssemblyPhysicalReport,
  importStudioStepAssembly,
} from '../src/assembly';
import {
  exportMjcf,
  exportUrdf,
  importMjcfToStudioDoc,
  importUrdfToStudioDoc,
  readMjcf,
  readUrdf,
} from '../src/robot';
import { partsOf, robotViewOf, treeOf } from '../src/robot/verbs';
import { assemblyPlacedBodies } from '../src/team/clearanceMap';
import { jointSettingsOut } from '../src/robot/units';
import type { JointSettings } from '../src/doc/domainTypes';

const evaluate = async (doc: StudioDoc) => evaluateDoc(doc, 1);

function buildLinkArmDoc(lengthMM: number, radiusMM: number, axisNext: [number, number, number]): {
  doc: StudioDoc;
  proxCyl: string;
  proxCap: string;
  distCyl: string;
  distCap: string;
} {
  // Proximal cylindrical hub along +Z at [0,0,0], arm beam, and distal cylindrical boss at [lengthMM, 0, 10]
  let doc = cylinderPart(radiusMM, 16);
  const beamS = doc.nodes.length;
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, -radiusMM * 0.6],
    max: [lengthMM, radiusMM * 0.6],
    plane: { origin: [0, 0, 3], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  const beamE = doc.nodes.length;
  doc = withNode(doc, { kind: 'extrude', sketch: beamS, height: 10 });
  const u1 = doc.nodes.length;
  doc = withNode(doc, {
    kind: 'union',
    left: { node: 1, side: 'solid' },
    right: { node: beamE, side: 'solid' },
  });

  const n = axisNext;
  const xRef: [number, number, number] = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const d = xRef[0] * n[0] + xRef[1] * n[1] + xRef[2] * n[2];
  const xl = Math.hypot(xRef[0] - d * n[0], xRef[1] - d * n[1], xRef[2] - d * n[2]) || 1;
  const xAxis: [number, number, number] = [
    (xRef[0] - d * n[0]) / xl,
    (xRef[1] - d * n[1]) / xl,
    (xRef[2] - d * n[2]) / xl,
  ];

  const distS = doc.nodes.length;
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: radiusMM * 0.85,
    plane: { origin: [lengthMM, 0, 14], normal: n, xAxis },
  });
  const distE = doc.nodes.length;
  doc = withNode(doc, { kind: 'extrude', sketch: distS, height: 12 });
  doc = withNode(doc, {
    kind: 'union',
    left: { node: u1, side: 'solid' },
    right: { node: distE, side: 'solid' },
  });

  return {
    doc,
    proxCyl: 'n1.side0',
    proxCap: 'n1.bottom',
    distCyl: `n${distE}.side0`,
    distCap: `n${distE}.bottom`,
  };
}

async function build6RRobotAssembly() {
  // Base pedestal (`base`) + 6 articulated links (`p1`..`p6`) = 7 links, 6 revolute joints
  const linkAxes: [number, number, number][] = [
    [0, 0, 1],
    [0, 1, 0],
    [0, 1, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const baseSpec = buildLinkArmDoc(45, 16, linkAxes[0]);
  let doc: StudioDoc = baseSpec.doc;

  let prevPart = 'base';
  let prevDistCyl = baseSpec.distCyl;
  let prevDistCap = baseSpec.distCap;

  const jointKeys: string[] = [];
  const jointsSettings: Record<string, JointSettings> = {};

  for (let i = 0; i < 6; i++) {
    const nextAxis = linkAxes[(i + 1) % linkAxes.length];
    const spec = buildLinkArmDoc(40 - i * 3, 13 - i * 0.8, nextAxis);
    const added = addPart(doc, {
      name: `Link_${i + 1}`,
      doc: spec.doc,
      position: [45 * (i + 1), 0, 14 * (i + 1)],
    });
    doc = added.doc;

    doc = addMate(doc, {
      kind: 'concentric',
      a: { part: prevPart, face: prevDistCyl },
      b: { part: added.id, face: spec.proxCyl },
    }).doc;
    doc = addMate(doc, {
      kind: 'coincident',
      a: { part: prevPart, face: prevDistCap },
      b: { part: added.id, face: spec.proxCap },
      flip: true,
    }).doc;

    const jKey = `${prevPart}~${added.id}`;
    jointKeys.push(jKey);
    jointsSettings[jKey] = jointSettingsOut('revolute', {
      lower: -1.5 - i * 0.1,
      upper: 1.5 + i * 0.1,
      effort: 40 - i * 4,
      velocity: 2.5 + i * 0.3,
    });

    prevPart = added.id;
    prevDistCyl = spec.distCyl;
    prevDistCap = spec.distCap;
  }

  doc = {
    ...doc,
    robot: {
      version: 1,
      base: 'base',
      joints: jointsSettings,
    },
  };

  const rBase = await evaluate(doc);
  const view = await robotViewOf(doc, rBase.ok ? rBase.bodies : [], evaluate);
  const tree = treeOf(view);
  assert.equal(tree.joints.length, 6, '6R robot has 6 joints');
  assert.equal(tree.links.length, 7, '6R robot has 7 links');
  const partOf = partsOf(view);
  return { doc, tree, partOf, jointKeys };
}

test('#4417 6R robot URDF & MJCF export with actuators/damping/armature and lossless bidirectional import', async () => {
  const { tree, partOf, jointKeys } = await build6RRobotAssembly();

  const actuatorCycle: ('motor' | 'position' | 'velocity')[] = [
    'motor',
    'position',
    'velocity',
    'motor',
    'position',
    'velocity',
  ];

  const urdfControls = Object.fromEntries(
    jointKeys.map((k, i) => [
      k,
      {
        damping: 0.35 + i * 0.05,
        friction: 0.1 + i * 0.02,
        actuatorKind: actuatorCycle[i],
        mechanicalReduction: 50 + i * 10,
      },
    ]),
  );
  const mjcfControls = Object.fromEntries(
    jointKeys.map((k, i) => [
      k,
      {
        damping: 0.35 + i * 0.05,
        armature: 0.015 + i * 0.005,
        frictionloss: 0.08,
        actuatorKind: actuatorCycle[i],
        ...(actuatorCycle[i] === 'position' ? { kp: 120 } : {}),
        ...(actuatorCycle[i] === 'velocity' ? { kv: 25 } : {}),
        gear: 1,
      },
    ]),
  );

  // 1. Export URDF & validate structure
  const urdfRes = exportUrdf(tree, partOf, 'six_dof_arm', { jointControls: urdfControls });
  if (!urdfRes.ok) throw new Error('URDF export failed');
  const urdfFiles = new Set(urdfRes.files.map(f => f.path));
  const urdfChecked = readUrdf(urdfRes.urdf, urdfFiles);
  assert.deepEqual(urdfChecked.issues, []);
  assert.equal(urdfChecked.model.transmissions?.length, 6);

  // 2. Export MJCF & validate structure
  const mjcfRes = exportMjcf(tree, partOf, 'six_dof_arm', [], { jointControls: mjcfControls });
  if (!mjcfRes.ok) throw new Error('MJCF export failed');
  const mjcfFiles = new Set(mjcfRes.files.map(f => f.path));
  const mjcfChecked = readMjcf(mjcfRes.xml, mjcfFiles);
  assert.deepEqual(mjcfChecked.issues, []);
  assert.equal(mjcfChecked.model.actuators?.length, 6);

  // 3. Import URDF -> UnifiedAssemblyGraph + StudioDoc and verify 100% link tree, axes, limits, actuators, mass & inertia
  const impUrdf = importUrdfToStudioDoc(urdfRes.urdf);
  assert.equal(impUrdf.graph.nodes.length, 7);
  assert.equal(impUrdf.graph.mates.length, 6);
  assert.equal(impUrdf.joints.length, 6);

  for (let i = 0; i < 6; i++) {
    const srcJoint = tree.joints[i];
    const expJointName = urdfRes.names.joints[srcJoint.key];
    const gotJoint = impUrdf.joints.find(j => j.name === expJointName)!;
    assert.ok(gotJoint, `imported URDF joint ${expJointName}`);
    assert.equal(gotJoint.type, 'revolute');

    // Axis match (world unit vector dot == 1)
    const axisDot =
      gotJoint.axisWorld[0] * srcJoint.axis[0]
      + gotJoint.axisWorld[1] * srcJoint.axis[1]
      + gotJoint.axisWorld[2] * srcJoint.axis[2];
    assert.ok(Math.abs(axisDot - 1) < 1e-6, `URDF joint ${i} axis dot=${axisDot}`);

    // Limits match 100%
    assert.ok(Math.abs((gotJoint.limitSI?.lower ?? 0) - srcJoint.limit!.lower!) < 1e-9);
    assert.ok(Math.abs((gotJoint.limitSI?.upper ?? 0) - srcJoint.limit!.upper!) < 1e-9);
    assert.ok(Math.abs((gotJoint.limitSI?.effort ?? 0) - srcJoint.limit!.effort!) < 1e-9);
    assert.ok(Math.abs((gotJoint.limitSI?.velocity ?? 0) - srcJoint.limit!.velocity!) < 1e-9);

    // Dynamics & actuator transmission match
    assert.equal(gotJoint.dynamics?.actuatorKind, actuatorCycle[i]);
    assert.ok(Math.abs((gotJoint.dynamics?.damping ?? 0) - (0.35 + i * 0.05)) < 1e-9);
    assert.equal(gotJoint.dynamics?.mechanicalReduction, 50 + i * 10);
  }

  // Verify live StudioDoc reconstructed joint tree & physical mass report
  const rebBase = await evaluate(impUrdf.doc);
  const rebuiltView = await robotViewOf(impUrdf.doc, rebBase.ok ? rebBase.bodies : [], evaluate);
  const rebuiltTree = treeOf(rebuiltView);
  assert.equal(rebuiltTree.joints.length, 6);
  assert.ok(rebuiltTree.joints.every(j => j.type === 'revolute'));

  // 4. Import MJCF -> UnifiedAssemblyGraph + StudioDoc and verify 100% link tree, axes, limits, damping, armature, mass & inertia
  const impMjcf = importMjcfToStudioDoc(mjcfRes.xml);
  assert.equal(impMjcf.graph.nodes.length, 7);
  assert.equal(impMjcf.joints.length, 6);

  for (let i = 0; i < 6; i++) {
    const srcJoint = tree.joints[i];
    const expJointName = mjcfRes.names.joints[srcJoint.key];
    const gotJoint = impMjcf.joints.find(j => j.name === expJointName)!;
    assert.ok(gotJoint, `imported MJCF joint ${expJointName}`);
    assert.equal(gotJoint.type, 'revolute');
    const axisDot =
      gotJoint.axisWorld[0] * srcJoint.axis[0]
      + gotJoint.axisWorld[1] * srcJoint.axis[1]
      + gotJoint.axisWorld[2] * srcJoint.axis[2];
    assert.ok(Math.abs(axisDot - 1) < 1e-6);
    assert.ok(Math.abs((gotJoint.limitSI?.lower ?? 0) - srcJoint.limit!.lower!) < 1e-9);
    assert.ok(Math.abs((gotJoint.limitSI?.upper ?? 0) - srcJoint.limit!.upper!) < 1e-9);
    assert.equal(gotJoint.dynamics?.actuatorKind, actuatorCycle[i]);
    assert.ok(Math.abs((gotJoint.dynamics?.damping ?? 0) - (0.35 + i * 0.05)) < 1e-9);
    assert.ok(Math.abs((gotJoint.dynamics?.armature ?? 0) - (0.015 + i * 0.005)) < 1e-9);
  }

  // Compare URDF vs MJCF imported link masses and 6-component inertia tensors (100% SI agreement)
  for (let li = 0; li < impUrdf.links.length; li++) {
    const uLink = impUrdf.links[li];
    const mLink = impMjcf.links.find(l => l.name === uLink.name)!;
    assert.ok(mLink, `matching MJCF link ${uLink.name}`);
    assert.ok(uLink.inertial && mLink.inertial);
    assert.ok(Math.abs(uLink.inertial.massKg - mLink.inertial.massKg) < 1e-9);
    for (let k = 0; k < 6; k++) {
      assert.ok(
        Math.abs(uLink.inertial.inertiaTensorKgM2[k] - mLink.inertial.inertiaTensorKgM2[k]) < 1e-9,
        `link ${uLink.name} inertia[${k}] mismatch`,
      );
    }
  }

  const physReport = computeAssemblyPhysicalReport(impUrdf.doc, rebBase.ok ? rebBase.bodies : []);
  const expectedTotalMass = impUrdf.links.reduce((s, l) => s + (l.inertial?.massKg ?? 0), 0);
  assert.ok(Math.abs(physReport.totalMassKg - expectedTotalMass) < 1e-6);
});

function buildLoftedBsplinePart(): StudioDoc {
  // Bilinear/rational lofted flange solid producing B-spline surfaces (#4320)
  let d = emptyDoc();
  d = withNode(d, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-15, -10],
    max: [15, 10],
  });
  d = withNode(d, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-10, -14],
    max: [12, 8],
  });
  d = withNode(d, {
    kind: 'loft',
    sections: [
      { sketch: 0, z: 0 },
      { sketch: 1, z: 18 },
    ],
  });
  return d;
}

async function totalAssemblyVolumeAndBounds(doc: StudioDoc): Promise<{
  volume: number;
  min: [number, number, number];
  max: [number, number, number];
}> {
  const placed = await assemblyPlacedBodies(doc, evaluate);
  let vol = 0;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const item of placed) {
    if (item.brep) {
      vol += brepMassProperties(item.brep, 1).volume;
    }
    const { m, t } = item.pose;
    const P = item.mesh.positions;
    for (let i = 0; i < P.length; i += 3) {
      const lx = P[i], ly = P[i + 1], lz = P[i + 2];
      const wx = m[0] * lx + m[1] * ly + m[2] * lz + t[0];
      const wy = m[3] * lx + m[4] * ly + m[5] * lz + t[1];
      const wz = m[6] * lx + m[7] * ly + m[8] * lz + t[2];
      if (wx < min[0]) min[0] = wx;
      if (wy < min[1]) min[1] = wy;
      if (wz < min[2]) min[2] = wz;
      if (wx > max[0]) max[0] = wx;
      if (wy > max[1]) max[1] = wy;
      if (wz > max[2]) max[2] = wz;
    }
  }
  return { volume: vol, min, max };
}

test('#4417 10-part 2-level assembly STEP AP242 round-trip preserves hierarchy, mass <= 0.1%, and B-spline <= 0.01 mm', async () => {
  const bsplineShroud = buildLoftedBsplinePart();
  const pinPart = cylinderPart(4, 16);
  const blockPart = rectanglePart(24, 20, 8);

  // Sub-assembly A (3 leaf parts: 1 lofted B-spline shroud + 2 pins)
  let subA = emptyDoc();
  subA = addPart(subA, { name: 'Shroud_A', doc: bsplineShroud, position: [0, 0, 0] }).doc;
  subA = addPart(subA, { name: 'Pin_A1', doc: pinPart, position: [-20, 0, 0] }).doc;
  subA = addPart(subA, { name: 'Pin_A2', doc: pinPart, position: [20, 0, 0] }).doc;

  // Sub-assembly B (3 leaf parts: 1 lofted B-spline shroud + 2 blocks)
  let subB = emptyDoc();
  subB = addPart(subB, { name: 'Shroud_B', doc: bsplineShroud, position: [0, 0, 0] }).doc;
  subB = addPart(subB, { name: 'Block_B1', doc: blockPart, position: [0, 25, 0] }).doc;
  subB = addPart(subB, { name: 'Block_B2', doc: blockPart, position: [0, -25, 0] }).doc;

  // Top-level assembly: 4 direct leaf parts + Sub-assembly A (3) + Sub-assembly B (3) = 10 leaf parts across 2 levels
  let top = emptyDoc();
  top = addPart(top, { name: 'Base_Plate', doc: rectanglePart(140, 100, 10), position: [-70, -50, -10] }).doc;
  top = addPart(top, { name: 'Center_Shroud', doc: bsplineShroud, position: [0, 0, 0] }).doc;
  top = addPart(top, { name: 'Post_L', doc: pinPart, position: [-55, -35, 0] }).doc;
  top = addPart(top, { name: 'Post_R', doc: pinPart, position: [55, 35, 0] }).doc;
  top = addPart(top, { name: 'Module_A', doc: subA, position: [-45, 20, 5], rotation: [0, 0, 90] }).doc;
  top = addPart(top, { name: 'Module_B', doc: subB, position: [45, -20, 5], rotation: [0, 0, -90] }).doc;

  const beforeStats = await totalAssemblyVolumeAndBounds(top);

  const stepOut = exportStudioStep(top, {
    name: 'ten_part_two_level',
    schema: 'AP242',
    timestamp: '2026-12-17T00:00:00',
  });
  assert.ok(stepOut.text.includes('AP242') || stepOut.text.includes('MANIFOLD_SOLID_BREP'));
  assert.ok(/B_SPLINE_SURFACE/.test(stepOut.text), 'STEP AP242 contains B-spline surfaces');

  const imported = importStudioStepAssembly(stepOut.text);
  if (!imported) throw new Error('Expected STEP assembly import result');
  assert.equal(imported.schema, 'AP242');
  assert.equal(imported.leafOccurrenceCount, 10, '10 leaf occurrences preserved');

  // Verify 2-level hierarchy: 6 top-level occurrences (4 leaf parts + 2 nested sub-assemblies of 3 children each)
  const topInstances = imported.doc.instances ?? [];
  assert.equal(topInstances.length, 6, '6 top-level occurrences');
  const nestedSubAssemblies = topInstances.filter(i => (i.doc.instances?.length ?? 0) > 0);
  assert.equal(nestedSubAssemblies.length, 2, '2 second-level sub-assemblies');
  assert.deepEqual(
    nestedSubAssemblies.map(s => s.doc.instances!.length).sort(),
    [3, 3],
    'both sub-assemblies preserve 3 child occurrences each',
  );

  const afterStats = await totalAssemblyVolumeAndBounds(imported.doc);
  const relMassError = Math.abs(afterStats.volume - beforeStats.volume) / beforeStats.volume;
  assert.ok(relMassError <= 0.001, `mass/volume relative error ${relMassError} exceeds 0.1%`);

  for (let c = 0; c < 3; c++) {
    const minDev = Math.abs(afterStats.min[c] - beforeStats.min[c]);
    const maxDev = Math.abs(afterStats.max[c] - beforeStats.max[c]);
    assert.ok(minDev <= 0.01, `B-spline min[${c}] deviation ${minDev} mm > 0.01 mm`);
    assert.ok(maxDev <= 0.01, `B-spline max[${c}] deviation ${maxDev} mm > 0.01 mm`);
  }
});

test('#5263: Geared MJCF ctrlrange scaling, round-trip limits to 1e-12, and multi-branch root-link inertia distribution with zero phantom mass', async () => {
  // 1. Geared MJCF actuator export -> import round-trip for motor (gear=100), position (gear=-80), velocity (gear=100)
  const { doc } = await build6RRobotAssembly();
  const baseEval = await evaluate(doc);
  assert.ok(baseEval.ok);
  const view = await robotViewOf(doc, baseEval.bodies, evaluate);
  const tree = treeOf(view);
  const partOf = partsOf(view);

  const jointControls: Record<string, { actuatorKind: 'motor' | 'position' | 'velocity'; gear: number; kp?: number; kv?: number }> = {
    [tree.joints[0].key]: { actuatorKind: 'motor', gear: 100 },
    [tree.joints[1].key]: { actuatorKind: 'position', gear: -80, kp: 200 },
    [tree.joints[2].key]: { actuatorKind: 'velocity', gear: 100, kv: 25 },
  };
  const mjcf = exportMjcf(tree, partOf, 'geared_bot', [], { jointControls });
  assert.equal(mjcf.ok, true);
  if (!mjcf.ok) return;

  const imp = importMjcfToStudioDoc(mjcf.xml);
  const j0 = imp.joints.find(j => j.name === mjcf.names.joints[tree.joints[0].key])!;
  const j1 = imp.joints.find(j => j.name === mjcf.names.joints[tree.joints[1].key])!;
  const j2 = imp.joints.find(j => j.name === mjcf.names.joints[tree.joints[2].key])!;

  // Motor: effort / |gear| on ctrlRange, restored to exact effort on import
  const expEffort0 = tree.joints[0].limit!.effort!;
  assert.ok(Math.abs(j0.dynamics!.ctrlRange![1] - expEffort0 / 100) < 1e-12);
  assert.ok(Math.abs(j0.limitSI!.effort! - expEffort0) < 1e-12);

  // Position with negative gear=-80: ctrlRange = [min(lo*gear, hi*gear), max(lo*gear, hi*gear)]
  const lo1 = tree.joints[1].limit!.lower!;
  const hi1 = tree.joints[1].limit!.upper!;
  const expPosMin = Math.min(lo1 * -80, hi1 * -80);
  const expPosMax = Math.max(lo1 * -80, hi1 * -80);
  assert.ok(Math.abs(j1.dynamics!.ctrlRange![0] - expPosMin) < 1e-9);
  assert.ok(Math.abs(j1.dynamics!.ctrlRange![1] - expPosMax) < 1e-9);

  // Velocity with gear=100: ctrlRange = [-vel*|gear|, +vel*|gear|], restored to exact velocity on import
  const expVel2 = tree.joints[2].limit!.velocity!;
  assert.ok(Math.abs(j2.dynamics!.ctrlRange![1] - expVel2 * 100) < 1e-9);
  assert.ok(Math.abs(j2.limitSI!.velocity! - expVel2) < 1e-12);

  // 2. Multi-branch (4 child joints) URDF root link without visual geometry: zero phantom aluminium boss mass
  const fourBranchUrdf = `<?xml version="1.0"?>
<robot name="quad_hub">
  <link name="base_link">
    <inertial>
      <origin xyz="0.01 -0.02 0.03" rpy="0 0 0"/>
      <mass value="0.055"/>
      <inertia ixx="0.0004" ixy="0" ixz="0" iyy="0.0005" iyz="0" izz="0.0006"/>
    </inertial>
  </link>
  <link name="leg1"><inertial><origin xyz="0 0 0"/><mass value="0.02"/><inertia ixx="1e-5" ixy="0" ixz="0" iyy="1e-5" iyz="0" izz="1e-5"/></inertial></link>
  <link name="leg2"><inertial><origin xyz="0 0 0"/><mass value="0.02"/><inertia ixx="1e-5" ixy="0" ixz="0" iyy="1e-5" iyz="0" izz="1e-5"/></inertial></link>
  <link name="leg3"><inertial><origin xyz="0 0 0"/><mass value="0.02"/><inertia ixx="1e-5" ixy="0" ixz="0" iyy="1e-5" iyz="0" izz="1e-5"/></inertial></link>
  <link name="leg4"><inertial><origin xyz="0 0 0"/><mass value="0.02"/><inertia ixx="1e-5" ixy="0" ixz="0" iyy="1e-5" iyz="0" izz="1e-5"/></inertial></link>
  <joint name="j1" type="revolute"><parent link="base_link"/><child link="leg1"/><origin xyz="0.05 0 0"/><axis xyz="0 0 1"/><limit lower="-1" upper="1" effort="5" velocity="2"/></joint>
  <joint name="j2" type="revolute"><parent link="base_link"/><child link="leg2"/><origin xyz="-0.05 0 0"/><axis xyz="0 0 1"/><limit lower="-1" upper="1" effort="5" velocity="2"/></joint>
  <joint name="j3" type="revolute"><parent link="base_link"/><child link="leg3"/><origin xyz="0 0.05 0"/><axis xyz="0 0 1"/><limit lower="-1" upper="1" effort="5" velocity="2"/></joint>
  <joint name="j4" type="revolute"><parent link="base_link"/><child link="leg4"/><origin xyz="0 -0.05 0"/><axis xyz="0 0 1"/><limit lower="-1" upper="1" effort="5" velocity="2"/></joint>
</robot>`;
  const quad = importUrdfToStudioDoc(fourBranchUrdf);
  assert.equal(Object.keys(quad.doc.outputs).length, 4, '4-branch root link emits 4 boss bodies');
  const quadBaseEv = await evaluate(quad.doc);
  assert.ok(quadBaseEv.ok);
  const phys = computeAssemblyPhysicalReport(quad.doc, quadBaseEv.bodies);
  const expectedMass = 0.055 + 4 * 0.02;
  assert.ok(
    Math.abs(phys.totalMassKg - expectedMass) < 1e-9,
    `4-branch root link total mass ${phys.totalMassKg} must equal ${expectedMass} (zero phantom boss mass)`,
  );
  // Base-only mass check (no instances)
  const baseOnly = computeAssemblyPhysicalReport({ ...quad.doc, instances: [] }, quadBaseEv.bodies);
  assert.ok(Math.abs(baseOnly.totalMassKg - 0.055) < 1e-9, `base mass=${baseOnly.totalMassKg}`);
  assert.ok(Math.abs(baseOnly.centerOfMassMm[0] - 10) < 1e-6);
  assert.ok(Math.abs(baseOnly.centerOfMassMm[1] - -20) < 1e-6);
  assert.ok(Math.abs(baseOnly.centerOfMassMm[2] - 30) < 1e-6);
});
