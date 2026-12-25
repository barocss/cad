import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  exportUrdfRobot,
  importUrdfRobot,
  verifyUrdfRoundTrip,
} from '../src/robot-import.ts';

const SAMPLE_ARM_URDF = `<?xml version="1.0"?>
<robot name="mini_arm">
  <link name="base_link">
    <inertial>
      <origin xyz="0 0 0.02" rpy="0 0 0"/>
      <mass value="0.5"/>
      <inertia ixx="0.001" ixy="0" ixz="0" iyy="0.001" iyz="0" izz="0.002"/>
    </inertial>
    <visual>
      <origin xyz="0 0 0" rpy="0 0 0"/>
      <geometry><mesh filename="meshes/base.stl" scale="1 1 1"/></geometry>
    </visual>
  </link>
  <link name="arm_link">
    <inertial>
      <origin xyz="0.05 0 0" rpy="0 0 0"/>
      <mass value="0.25"/>
      <inertia ixx="0.0002" ixy="0" ixz="0" iyy="0.0004" iyz="0" izz="0.0004"/>
    </inertial>
  </link>
  <link name="follower_link"/>
  <joint name="shoulder" type="revolute">
    <parent link="base_link"/>
    <child link="arm_link"/>
    <origin xyz="0 0 0.05" rpy="0 0 0"/>
    <axis xyz="0 0 1"/>
    <limit lower="-1.57" upper="1.57" effort="5.0" velocity="2.0"/>
  </joint>
  <joint name="follower" type="revolute">
    <parent link="arm_link"/>
    <child link="follower_link"/>
    <origin xyz="0.1 0 0" rpy="0 0 0"/>
    <axis xyz="0 1 0"/>
    <limit lower="-0.5" upper="0.5" effort="2.0" velocity="1.0"/>
    <mimic joint="shoulder" multiplier="0.5" offset="0.1"/>
  </joint>
  <gazebo reference="base_link"><mu1>0.8</mu1></gazebo>
  <transmission name="t1"/>
</robot>`;

describe('robot-import (#3717)', () => {
  it('parses links, joints, limits, mimic, inertial, mesh refs, and records unsupported elements as notes', () => {
    const model = importUrdfRobot(SAMPLE_ARM_URDF);
    assert.equal(model.name, 'mini_arm');
    assert.equal(model.meshMode, 'reference');
    assert.equal(model.rootLink, 'base_link');
    assert.equal(model.links.length, 3);
    assert.equal(model.joints.length, 2);
    assert.equal(model.links[0].inertial?.massKg, 0.5);
    assert.equal(model.links[0].meshes[0].filename, 'meshes/base.stl');
    assert.equal(model.joints[0].limit?.upper, 1.57);
    assert.equal(model.joints[1].mimic?.joint, 'shoulder');
    assert.equal(model.joints[1].mimic?.multiplier, 0.5);

    const unsupportedTags = model.notes
      .filter((n) => n.kind === 'unsupported_element')
      .map((n) => n.element);
    assert.ok(unsupportedTags.includes('gazebo'));
    assert.ok(unsupportedTags.includes('transmission'));
  });

  it('preserves tree, limits, mimic, and inertial within tolerance on import -> export -> import round-trip', () => {
    const report = verifyUrdfRoundTrip(SAMPLE_ARM_URDF, 1e-9);
    assert.equal(report.ok, true);
    assert.equal(report.linkCountMatch, true);
    assert.equal(report.jointCountMatch, true);
    assert.equal(report.mismatches.length, 0);
    assert.equal(report.maxError, 0);

    const exported = exportUrdfRobot(importUrdfRobot(SAMPLE_ARM_URDF));
    assert.ok(exported.includes('<mimic joint="shoulder" multiplier="0.5" offset="0.1"/>'));
  });

  it('#5439: rejects kinematic cycles, missing parent/child links, zero-vector joint axes, and negative mass/inertia', () => {
    const cyclicUrdf = `<robot name="cyclic_bot">
      <link name="linkA"/>
      <link name="linkB"/>
      <joint name="j1" type="revolute"><parent link="linkA"/><child link="linkB"/><axis xyz="0 0 1"/></joint>
      <joint name="j2" type="revolute"><parent link="linkB"/><child link="linkA"/><axis xyz="0 0 1"/></joint>
    </robot>`;
    assert.throws(() => importUrdfRobot(cyclicUrdf), /kinematic cycle/i);
    assert.throws(() => verifyUrdfRoundTrip(cyclicUrdf), /kinematic cycle/i);

    const attachedCycleUrdf = `<robot name="attached_cycle">
      <link name="root"/>
      <link name="a"/>
      <link name="b"/>
      <joint name="j0" type="fixed"><parent link="root"/><child link="a"/></joint>
      <joint name="j1" type="revolute"><parent link="a"/><child link="b"/><axis xyz="0 0 1"/></joint>
      <joint name="j2" type="revolute"><parent link="b"/><child link="a"/><axis xyz="0 0 1"/></joint>
    </robot>`;
    assert.throws(() => importUrdfRobot(attachedCycleUrdf), /kinematic cycle/i);

    const missingLinkUrdf = `<robot name="dangling">
      <link name="base_link"/>
      <joint name="j1" type="fixed"><parent link="base_link"/><child link="ghost_link"/></joint>
    </robot>`;
    assert.throws(() => importUrdfRobot(missingLinkUrdf), /missing child link/i);

    for (const jType of ['revolute', 'prismatic', 'continuous']) {
      const zeroAxisUrdf = `<robot name="zero_axis">
        <link name="base"/>
        <link name="tip"/>
        <joint name="j1" type="${jType}"><parent link="base"/><child link="tip"/><axis xyz="0 0 0"/></joint>
      </robot>`;
      assert.throws(() => importUrdfRobot(zeroAxisUrdf), /non-zero vector/i);
    }

    const negMassUrdf = `<robot name="neg_mass">
      <link name="base"><inertial><mass value="-5.0"/><inertia ixx="1" ixy="0" ixz="0" iyy="1" iyz="0" izz="1"/></inertial></link>
    </robot>`;
    assert.throws(() => importUrdfRobot(negMassUrdf), /mass/i);

    const negInertiaUrdf = `<robot name="neg_inertia">
      <link name="base"><inertial><mass value="1.0"/><inertia ixx="-2" ixy="0" ixz="0" iyy="1" iyz="0" izz="1"/></inertial></link>
    </robot>`;
    assert.throws(() => importUrdfRobot(negInertiaUrdf), /inertia/i);
  });

  it('#5439: escapes XML special characters in exportUrdfRobot attributes and round-trips cleanly', () => {
    const model = {
      format: 'urdf',
      name: 'arm & "claw" <v1>',
      meshMode: 'reference',
      rootLink: 'base & <0>',
      links: [
        {
          name: 'base & <0>',
          meshes: [
            {
              kind: 'visual',
              filename: 'meshes/a&b "test" <1>.stl',
              scale: { x: 1, y: 1, z: 1 },
              origin: { xyz: { x: 0, y: 0, z: 0 }, rpy: { x: 0, y: 0, z: 0 } },
            },
          ],
        },
        { name: 'tip\'s', meshes: [] },
      ],
      joints: [
        {
          name: 'j"1"',
          type: 'revolute',
          parent: 'base & <0>',
          child: 'tip\'s',
          origin: { xyz: { x: 0, y: 0, z: 0 }, rpy: { x: 0, y: 0, z: 0 } },
          axis: { x: 0, y: 0, z: 1 },
        },
      ],
      notes: [],
    };
    const xml = exportUrdfRobot(model);
    assert.ok(xml.includes('name="arm &amp; &quot;claw&quot; &lt;v1&gt;"'));
    assert.ok(xml.includes('filename="meshes/a&amp;b &quot;test&quot; &lt;1&gt;.stl"'));
    assert.ok(!xml.includes('<v1>'));

    const roundTripped = importUrdfRobot(xml);
    assert.equal(roundTripped.name, model.name);
    assert.equal(roundTripped.links[0].name, 'base & <0>');
    assert.equal(roundTripped.links[0].meshes[0].filename, 'meshes/a&b "test" <1>.stl');
    assert.equal(roundTripped.joints[0].name, 'j"1"');
    assert.equal(roundTripped.joints[0].child, 'tip\'s');
  });
});
