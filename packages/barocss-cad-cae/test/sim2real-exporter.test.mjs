import test from 'node:test';
import assert from 'node:assert/strict';

import {
  exportMujocoMjcf,
  exportOpenUsdPhysics,
  exportRos2Urdf,
  exportSim2RealBundle,
} from '../src/analysis/sim2real-exporter.ts';

const sampleRobot = {
  name: 'arm_v1',
  links: [
    {
      name: 'base_link',
      inertia: { massKg: 2.5, com: [0, 0, 0.05], ixx: 0.01, iyy: 0.01, izz: 0.015 },
    },
    {
      name: 'link_1',
      inertia: { massKg: 1.2, com: [0, 0, 0.15], ixx: 0.008, iyy: 0.008, izz: 0.004 },
      meshPath: 'meshes/link_1.glb',
    },
  ],
  joints: [
    {
      name: 'shoulder_yaw',
      kind: 'revolute',
      parent: 'base_link',
      child: 'link_1',
      origin: [0, 0, 0.1],
      axis: [0, 0, 1],
      lowerLimit: -1.57,
      upperLimit: 1.57,
      damping: 0.2,
    },
  ],
};

test('exportOpenUsdPhysics emits valid UsdPhysics header, rigid bodies, and joint', () => {
  const usda = exportOpenUsdPhysics(sampleRobot);
  assert.match(usda, /^#usda 1\.0/);
  assert.match(usda, /PhysicsArticulationRootAPI/);
  assert.match(usda, /PhysicsRigidBodyAPI/);
  assert.match(usda, /def PhysicsRevoluteJoint "shoulder_yaw"/);
  assert.match(usda, /physics:lowerLimit = -1\.57/);
});

test('exportMujocoMjcf emits valid MJCF body, inertial, joint, and mesh geom', () => {
  const mjcf = exportMujocoMjcf(sampleRobot);
  assert.match(mjcf, /<mujoco model="arm_v1">/);
  assert.match(mjcf, /<inertial .* mass="1\.2"/);
  assert.match(mjcf, /<joint name="shoulder_yaw" type="hinge"/);
  assert.match(mjcf, /<geom type="mesh" mesh="meshes\/link_1\.glb"/);
});

test('exportRos2Urdf emits valid URDF links, inertia, and joint limits', () => {
  const urdf = exportRos2Urdf(sampleRobot);
  assert.match(urdf, /<robot name="arm_v1">/);
  assert.match(urdf, /<mass value="2\.5"/);
  assert.match(urdf, /<joint name="shoulder_yaw" type="revolute">/);
  assert.match(urdf, /<dynamics damping="0\.2"/);
});

test('exportSim2RealBundle returns all three formats and rejects invalid robots', () => {
  const bundle = exportSim2RealBundle(sampleRobot);
  assert.ok(bundle.usda.length > 0);
  assert.ok(bundle.mjcf.length > 0);
  assert.ok(bundle.urdf.length > 0);

  assert.throws(
    () => exportRos2Urdf({ name: 'bad', links: [], joints: [] }),
    RangeError,
  );
  assert.throws(
    () =>
      exportMujocoMjcf({
        ...sampleRobot,
        joints: [
          {
            name: 'broken',
            kind: 'fixed',
            parent: 'base_link',
            child: 'missing_link',
          },
        ],
      }),
    RangeError,
  );
});
