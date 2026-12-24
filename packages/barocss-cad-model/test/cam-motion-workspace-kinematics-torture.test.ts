import test from 'node:test';
import assert from 'node:assert/strict';
import { camFacesOf, camLiftOf, camSupport, camValue, type CamLift } from '../src/robot/cam';
import { checkPath, duration, poseAt } from '../src/robot/motion';
import { workspaceMap } from '../src/robot/workspace';
import { forwardKinematics } from '../src/robot/fk';
import type { JointTree } from '../src/robot/joints';
import { emptyDoc, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { withNode } from '../src/doc/graph';

function buildNodes(nodes: ModelNode[]): StudioDoc {
  let doc = emptyDoc();
  for (const n of nodes) doc = withNode(doc, n);
  return doc;
}

function assertNear(actual: number, expected: number, tol = 1e-9, label = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${expected}, got ${actual} (|diff|=${Math.abs(actual - expected)})`,
  );
}

test('2A: checkPath catches mimic gear and mid-segment non-monotonic cam follower limit violations, and sparse waypoints hold omitted joints', () => {
  // 1. Gear mimic follower exceeds [-1.0, 1.0] rad at leader = 1.2 rad (2.5 * 1.2 = 3.0 rad)
  const gearTree: JointTree = {
    version: 1,
    base: 'L0',
    links: [
      { id: 'L0', part: 'L0', name: 'L0' },
      { id: 'L1', part: 'L1', name: 'L1' },
      { id: 'L2', part: 'L2', name: 'L2' },
    ],
    joints: [
      { key: 'leader', type: 'revolute', parent: 'L0', child: 'L1', axis: [0, 0, 1], origin: [0, 0, 0], limit: { lower: -2, upper: 2 }, mates: [] },
      {
        key: 'follower',
        type: 'revolute',
        parent: 'L0',
        child: 'L2',
        axis: [0, 0, 1],
        origin: [50, 0, 0],
        limit: { lower: -1.0, upper: 1.0 },
        mimic: { joint: 'leader', multiplier: 2.5, offset: 0 },
        mates: [],
      },
    ],
    loops: [],
    couplings: [],
    problems: [],
    notes: [],
  };
  const gearProbs = checkPath(gearTree, {
    waypoints: [{ leader: 0 }, { leader: 1.2 }],
    profile: 'trapezoid',
    limits: { leader: { v: 1, a: 2 } },
  });
  assert.equal(gearProbs.length, 1);
  assert.equal(gearProbs[0].code, 'JOINT_LIMIT');
  assert.match(gearProbs[0].message, /follower/);

  // 2. Non-monotonic cam follower: at theta = -pi/2 and +pi/2 follower lift is -6 mm (inside [-7, -2] or [-7, 2]?),
  // wait: let home theta=0 sit on nose (lift = 0), base circle drop = -6 mm; sweep from theta = -pi/2 (lift = -6) to +pi/2 (lift = -6)
  // crosses theta = 0 (lift = 0 mm) mid-segment! If follower upper limit is -2.0 mm, BOTH waypoints (-6 mm) are inside [-8, -2],
  // while mid-segment nose peak (0 mm > -2 mm) violates the upper stop!
  const RB = 14, RN = 6, C = 14;
  const camLift: CamLift = {
    mate: 'camMate',
    cam: 'camJ',
    follower: 'folJ',
    o: [0, 0, 0],
    a: [0, 0, 1],
    u: [0, 1, 0],
    uw: 1,
    points: [],
    arcs: [
      { c: [0, 0, 0], r: RB, from: 0, width: 2 * Math.PI },
      { c: [0, C, 0], r: RN, from: 0, width: 2 * Math.PI },
    ],
    h0: C + RN,
    reach: C + RN,
  };
  assertNear(camValue(camLift, -Math.PI / 2), -6, 1e-9, 'cam lift at -90 deg');
  assertNear(camValue(camLift, Math.PI / 2), -6, 1e-9, 'cam lift at +90 deg');
  assertNear(camValue(camLift, 0), 0, 1e-9, 'cam lift at 0 deg mid-segment peak');

  const camTree: JointTree = {
    version: 1,
    base: 'L0',
    links: [
      { id: 'L0', part: 'L0', name: 'L0' },
      { id: 'cam', part: 'cam', name: 'cam' },
      { id: 'fol', part: 'fol', name: 'fol' },
    ],
    joints: [
      { key: 'camJ', type: 'continuous', parent: 'L0', child: 'cam', axis: [0, 0, 1], origin: [0, 0, 0], mates: [] },
      {
        key: 'folJ',
        type: 'prismatic',
        parent: 'L0',
        child: 'fol',
        axis: [0, 1, 0],
        origin: [0, 20, 0],
        limit: { lower: -8, upper: -2 },
        mimic: { joint: 'camJ', multiplier: 0, offset: 0 },
        cam: camLift,
        mates: [],
      },
    ],
    loops: [],
    couplings: [],
    problems: [],
    notes: [],
  };
  const camProbs = checkPath(camTree, {
    waypoints: [{ camJ: -Math.PI / 2 }, { camJ: Math.PI / 2 }],
    profile: 'trapezoid',
    limits: { camJ: { v: 2, a: 4 } },
  });
  assert.equal(camProbs.length, 1, 'mid-segment cam nose peak past upper stop must emit JOINT_LIMIT');
  assert.equal(camProbs[0].code, 'JOINT_LIMIT');
  assert.match(camProbs[0].message, /segment 0->1: follower folJ/);

  // 3. Sparse multi-waypoint paths hold omitted joint values across segments and match duration()
  const twoJointTree: JointTree = {
    version: 1,
    base: 'L0',
    links: [
      { id: 'L0', part: 'L0', name: 'L0' },
      { id: 'L1', part: 'L1', name: 'L1' },
      { id: 'L2', part: 'L2', name: 'L2' },
    ],
    joints: [
      { key: 'j1', type: 'revolute', parent: 'L0', child: 'L1', axis: [0, 0, 1], origin: [0, 0, 0], limit: { lower: -3, upper: 3 }, mates: [] },
      { key: 'j2', type: 'revolute', parent: 'L1', child: 'L2', axis: [0, 0, 1], origin: [50, 0, 0], limit: { lower: -3, upper: 3 }, mates: [] },
    ],
    loops: [],
    couplings: [],
    problems: [],
    notes: [],
  };
  const sparsePath = {
    waypoints: [{ j1: 1.5, j2: 0 }, { j2: 1.0 }, { j1: 0.5 }],
    profile: 'trapezoid' as const,
    limits: { default: { v: 1, a: 2 } },
  };
  const denseEquiv = {
    waypoints: [{ j1: 1.5, j2: 0 }, { j1: 1.5, j2: 1.0 }, { j1: 0.5, j2: 1.0 }],
    profile: 'trapezoid' as const,
    limits: { default: { v: 1, a: 2 } },
  };
  assertNear(duration(sparsePath), duration(denseEquiv), 1e-12, 'sparse duration matches dense hold duration');
  const totalT = duration(sparsePath);
  for (let k = 0; k <= 10; k++) {
    const t = (totalT * k) / 10;
    const pSparse = poseAt(twoJointTree, sparsePath, t);
    const pDense = poseAt(twoJointTree, denseEquiv, t);
    assertNear(pSparse.j1, pDense.j1, 1e-12, `sparse j1 at t=${t}`);
    assertNear(pSparse.j2, pDense.j2, 1e-12, `sparse j2 at t=${t}`);
  }
});

test('2B: camSupport computes exact 3D Rodrigues support for inclined flat-faced followers, and camLiftOf bridges interior radial oil holes', () => {
  // 1. 45-deg inclined flat follower normal u = [0, sqrt(1/2), sqrt(1/2)] rotating around a = [0, 0, 1]
  const s2 = Math.SQRT1_2;
  const pts: readonly (readonly [number, number, number])[] = [
    [12, 4, 15],
    [-8, 10, 20],
    [5, -14, 7],
  ];
  const inclined: CamLift = {
    mate: 'mInclined',
    cam: 'c1',
    follower: 'f1',
    o: [0, 0, 0],
    a: [0, 0, 1],
    u: [0, s2, s2],
    uw: 1,
    points: [...pts],
    arcs: [],
    h0: 0,
    reach: 25,
  };
  for (let k = 0; k < 72; k++) {
    const th = (k * 2 * Math.PI) / 72;
    // Exact world rotation of each cam point p by +th about +Z projected onto u: (R_z(+th) p) . u
    const c = Math.cos(th), s = Math.sin(th);
    let oracle = -Infinity;
    for (const p of pts) {
      const py = s * p[0] + c * p[1];
      const pz = p[2];
      const val = py * s2 + pz * s2;
      if (val > oracle) oracle = val;
    }
    assertNear(camSupport(inclined, th), oracle, 1e-12, `inclined Rodrigues support at ${(k * 5)} deg`);
  }

  // 2. Cam lobe with a blind radial interior lubrication hole inside the follower track slab [2, 14]
  const RB = 14, RN = 6, C = 14;
  const a = (RB - RN) / C, b = Math.sqrt(1 - a * a), rnd = (v: number) => Math.round(v * 1e9) / 1e9;
  const p1: [number, number] = [rnd(RB * b), rnd(RB * a)];
  const p2: [number, number] = [rnd(RN * b), rnd(C + RN * a)];
  const q2: [number, number] = [rnd(-RN * b), rnd(C + RN * a)];
  const q1: [number, number] = [rnd(-RB * b), rnd(RB * a)];
  const baseNodes: ModelNode[] = [
    {
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: p1 },
        { kind: 'arc', start: p2, center: [0, C], direction: 'ccw' },
        { kind: 'line', start: q2 },
        { kind: 'arc', start: q1, center: [0, 0], direction: 'ccw' },
      ],
    } as ModelNode,
    { kind: 'extrude', sketch: 0, height: 16 } as ModelNode,
  ];
  const cleanLobe = buildNodes(baseNodes);
  const oiledLobe = buildNodes([
    ...baseNodes,
    { kind: 'sketch', profile: 'circle', center: [0, 8], radius: 1.5, plane: { origin: [0, 22, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] } } as ModelNode,
    { kind: 'extrude', sketch: 2, height: 5, op: 'cut', target: { node: 1, side: 'solid' } } as unknown as ModelNode,
  ]);
  const liftClean = camLiftOf({
    mate: 'lobe',
    cam: 'cam',
    follower: 'fol',
    faces: camFacesOf(cleanLobe),
    place: p => [p[0], p[1], p[2]],
    turn: v => [v[0], v[1], v[2]],
    o: [0, 0, 0],
    a: [0, 0, 1],
    u: [0, 1, 0],
    w: [0, 1, 0],
    lo: 2,
    hi: 14,
  });
  const liftOiled = camLiftOf({
    mate: 'lobe',
    cam: 'cam',
    follower: 'fol',
    faces: camFacesOf(oiledLobe),
    place: p => [p[0], p[1], p[2]],
    turn: v => [v[0], v[1], v[2]],
    o: [0, 0, 0],
    a: [0, 0, 1],
    u: [0, 1, 0],
    w: [0, 1, 0],
    lo: 2,
    hi: 14,
  });
  for (let k = 0; k < 72; k++) {
    const th = (k * 2 * Math.PI) / 72;
    assertNear(camValue(liftOiled, th), camValue(liftClean, th), 1e-6, `oiled cam bridged lift at ${(k * 5)} deg`);
  }
});

test('2C: workspaceMap excludes mimic/cam follower out-of-limit samples and honors one-sided revolute limits', () => {
  const coupledTree: JointTree = {
    version: 1,
    base: 'L0',
    links: [
      { id: 'L0', part: 'L0', name: 'L0' },
      { id: 'L1', part: 'L1', name: 'L1' },
      { id: 'L2', part: 'L2', name: 'L2' },
    ],
    joints: [
      // One-sided lower limit [0, pi] on leader
      { key: 'leader', type: 'revolute', parent: 'L0', child: 'L1', axis: [0, 0, 1], origin: [0, 0, 0], limit: { lower: 0 }, mates: [] },
      // 2x gear follower limited to [0, pi/2] -> leader > pi/4 (75% of [0, pi]) must be excluded!
      {
        key: 'follower',
        type: 'revolute',
        parent: 'L1',
        child: 'L2',
        axis: [0, 0, 1],
        origin: [100, 0, 0],
        limit: { lower: 0, upper: Math.PI / 2 },
        mimic: { joint: 'leader', multiplier: 2, offset: 0 },
        mates: [],
      },
    ],
    loops: [],
    couplings: [],
    problems: [],
    notes: [],
  };

  const ws = workspaceMap(coupledTree, { link: 'L2', tool: [200, 0, 0], samples: 200, h: 10 });
  assertNear(ws.ranges.leader[0], 0, 1e-12, 'one-sided lower limit respected');
  assertNear(ws.ranges.leader[1], Math.PI, 1e-12, 'default upper limit +pi');
  assert.ok(ws.excluded >= 140 && ws.excluded <= 160, `expected ~75% (150/200) follower-limit exclusions, got ${ws.excluded}`);

  // Every surviving voxel must lie strictly in the upper-half plane Y >= 0 (since q1 in [0, pi/4], q2 in [0, pi/2] -> Y > 0)
  for (const vox of ws.voxels) {
    assert.ok(vox.c[1] >= 0, `surviving workspace voxel must satisfy Y >= 0, got ${JSON.stringify(vox.c)}`);
  }
  assert.ok(ws.bounds && ws.bounds.min[1] >= 0, `workspace min Y must be >= 0, got ${ws.bounds?.min[1]}`);

  // Double-check against FK directly: count of valid Halton samples equals samples - excluded
  const totalCount = ws.voxels.reduce((sum, v) => sum + v.count, 0);
  assert.equal(totalCount + ws.excluded, 200);
  assert.ok(forwardKinematics(coupledTree, { leader: Math.PI / 3 }).outOfLimits.includes('follower'));
});
