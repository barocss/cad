import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAssemblySequence,
  computeKnollingLayout,
  evaluateAssemblyCameraAt,
  evaluateAssemblyPoseAt,
  type KnollingBodyInput,
} from '../src/assembly';

function makeBox(
  key: string,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  extra: Partial<KnollingBodyInput> = {},
): KnollingBodyInput {
  return {
    key,
    name: key,
    bounds: {
      min: [cx - sx / 2, cy - sy / 2, cz - sz / 2],
      max: [cx + sx / 2, cy + sy / 2, cz + sz / 2],
    },
    volumeMm3: sx * sy * sz,
    ...extra,
  };
}

/** Rotate an axis-aligned half-extent vector by exact extrinsic Euler XYZ (`Rz * Ry * Rx`) in degrees. */
function rotateExtentXYZ(size: readonly [number, number, number], rotDeg: readonly [number, number, number]): [number, number, number] {
  const rad = (d: number) => (d * Math.PI) / 180;
  const [cx, sx] = [Math.cos(rad(rotDeg[0])), Math.sin(rad(rotDeg[0]))];
  const [cy, sy] = [Math.cos(rad(rotDeg[1])), Math.sin(rad(rotDeg[1]))];
  const [cz, sz] = [Math.cos(rad(rotDeg[2])), Math.sin(rad(rotDeg[2]))];
  // Rows of R = Rz(rz) * Ry(ry) * Rx(rx).
  const r00 = cz * cy, r01 = cz * sy * sx - sz * cx, r02 = cz * sy * cx + sz * sx;
  const r10 = sz * cy, r11 = sz * sy * sx + cz * cx, r12 = sz * sy * cx - cz * sx;
  const r20 = -sy, r21 = cy * sx, r22 = cy * cx;
  return [
    Math.abs(r00) * size[0] + Math.abs(r01) * size[1] + Math.abs(r02) * size[2],
    Math.abs(r10) * size[0] + Math.abs(r11) * size[1] + Math.abs(r12) * size[2],
    Math.abs(r20) * size[0] + Math.abs(r21) * size[1] + Math.abs(r22) * size[2],
  ];
}

function buildSynthetic120Assembly(): KnollingBodyInput[] {
  const bodies: KnollingBodyInput[] = [];
  // 4 large structural/chassis & housing shells
  bodies.push(makeBox('core_chassis', 0, 0, 30, 140, 100, 60, { group: 'frame', materialKey: 'cast_iron' }));
  bodies.push(makeBox('tall_rib_frame', 0, -20, 90, 12, 60, 110, { group: 'frame', materialKey: 'steel' }));
  bodies.push(makeBox('outer_shell_top', 0, 0, 115, 160, 120, 26, { group: 'housing', materialKey: 'anodized_blue' }));
  bodies.push(makeBox('outer_cover_side', 82, 0, 55, 14, 110, 90, { group: 'housing', materialKey: 'anodized_blue' }));

  // 26 medium internal gears, shafts & bearings
  for (let i = 0; i < 26; i++) {
    const angle = (i / 26) * Math.PI * 2;
    const r = 18 + (i % 3) * 10;
    const kind = i % 3 === 0 ? 'gear' : i % 3 === 1 ? 'shaft' : 'bearing';
    bodies.push(makeBox(
      `internal_${kind}_${String(i).padStart(2, '0')}`,
      Math.cos(angle) * r,
      Math.sin(angle) * r,
      40 + (i % 4) * 8,
      kind === 'shaft' ? 12 : 28,
      kind === 'shaft' ? 12 : 28,
      kind === 'shaft' ? 58 : 14,
      { group: kind, materialKey: kind === 'gear' ? 'brass' : 'steel' },
    ));
  }

  // 30 medium brackets & flanges
  for (let i = 0; i < 30; i++) {
    const side = i % 2 === 0 ? 1 : -1;
    bodies.push(makeBox(
      `bracket_${String(i).padStart(2, '0')}`,
      side * (48 + (i % 5) * 6),
      -35 + (i % 6) * 14,
      20 + Math.floor(i / 10) * 28,
      24,
      18,
      16,
      { group: 'brackets', materialKey: 'alu' },
    ));
  }

  // 60 small fasteners (bolts & washers)
  for (let i = 0; i < 60; i++) {
    const angle = (i / 60) * Math.PI * 2;
    const r = 68;
    const kind = i % 2 === 0 ? 'bolt' : 'washer';
    bodies.push(makeBox(
      `m5_${kind}_${String(i).padStart(2, '0')}`,
      Math.cos(angle) * r,
      Math.sin(angle) * r,
      110,
      kind === 'bolt' ? 8 : 10,
      kind === 'bolt' ? 8 : 10,
      kind === 'bolt' ? 18 : 2,
      { group: kind === 'bolt' ? 'bolts' : 'washers', materialKey: 'chrome' },
    ));
  }
  assert.equal(bodies.length, 120);
  return bodies;
}

test('knolling layout packs 120-body assembly with ZERO pairwise AABB overlap, exact floorZ, and flat 90°-snap rotations', () => {
  const bodies = buildSynthetic120Assembly();
  const layout = computeKnollingLayout(bodies, { floorZ: 5, gapMm: 6, layFlat: true });
  assert.equal(layout.placements.length, 120);
  assert.equal(layout.byKey.size, 120);
  assert.equal(layout.floorZ, 5);
  assert.equal(layout.gapMm, 6);

  // Every body sits flush on z = floorZ, rotates flattest via exact 90°-snap Euler XYZ, and matches rotated AABB extents.
  const bodyByKey = new Map(bodies.map((b) => [b.key, b]));
  for (const p of layout.placements) {
    assert.ok(Math.abs(p.knollBounds.min[2] - 5) <= 1e-12, `${p.key} minZ=${p.knollBounds.min[2]}`);
    for (const deg of p.knollRotDeg) {
      assert.ok(deg === 0 || deg === 90, `expected 0 or 90 snap, got ${deg}`);
    }
    const orig = bodyByKey.get(p.key)!;
    const origSize: [number, number, number] = [
      orig.bounds.max[0] - orig.bounds.min[0],
      orig.bounds.max[1] - orig.bounds.min[1],
      orig.bounds.max[2] - orig.bounds.min[2],
    ];
    const rotated = rotateExtentXYZ(origSize, p.knollRotDeg);
    const minOrig = Math.min(...origSize);
    assert.ok(Math.abs(rotated[2] - minOrig) <= 1e-12, `${p.key} not laid flattest: z=${rotated[2]} vs min=${minOrig}`);
    assert.ok(Math.abs(p.knollSize[0] - rotated[0]) <= 1e-12);
    assert.ok(Math.abs(p.knollSize[1] - rotated[1]) <= 1e-12);
    assert.ok(Math.abs(p.knollSize[2] - rotated[2]) <= 1e-12);
    // Exact center consistency between assembled + knollTranslation and knollCenter.
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(p.assembledCenter[k] + p.knollTranslation[k] - p.knollCenter[k]) <= 1e-12);
    }
  }

  // Tall thin frame (`12 x 60 x 110`) must rotate so 12 mm is along Z and 110 mm along X.
  const tall = layout.byKey.get('tall_rib_frame')!;
  assert.deepEqual(tall.knollSize, [110, 60, 12]);

  // All 120 * 119 / 2 = 7,140 pairs strictly separated by >= gapMm (6 mm) in X or Y.
  let checkedPairs = 0;
  for (let i = 0; i < layout.placements.length; i++) {
    const a = layout.placements[i].knollBounds;
    for (let j = i + 1; j < layout.placements.length; j++) {
      const b = layout.placements[j].knollBounds;
      const gapX = Math.max(a.min[0] - b.max[0], b.min[0] - a.max[0]);
      const gapY = Math.max(a.min[1] - b.max[1], b.min[1] - a.max[1]);
      const sep = Math.max(gapX, gapY);
      assert.ok(sep >= 6 - 1e-9, `overlap/gap violation between ${layout.placements[i].key} and ${layout.placements[j].key}: sep=${sep}`);
      checkedPairs++;
    }
  }
  assert.equal(checkedPairs, 7140);

  // Determinism: shuffled input yields byte-identical layout.
  const reversed = [...bodies].reverse();
  const layout2 = computeKnollingLayout(reversed, { floorZ: 5, gapMm: 6, layFlat: true });
  assert.deepEqual(layout2.placements, layout.placements);
  assert.deepEqual(layout2.bounds, layout.bounds);
});

test('structural assembly sequence v2 orders 120-body waves, preserves exact t=0/t=1 poses, supports arc mode, and runs in < 50ms', () => {
  const bodies = buildSynthetic120Assembly();
  const layout = computeKnollingLayout(bodies, { floorZ: 0, gapMm: 5 });
  const t0 = performance.now();
  const seq = computeAssemblySequence(bodies, layout, { assembleEndT: 0.78 });
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 50, `Expected 120-body computeAssemblySequence < 50ms, got ${elapsedMs.toFixed(2)}ms`);
  assert.equal(seq.steps.length, 120);
  assert.equal(seq.assembleEndT, 0.78);
  assert.equal(seq.motionMode, 'linear-insert');

  // Monotonic time windows and structural waveDepth non-decreasing across non-fastener parts.
  let prevStructWave = -1;
  for (let i = 0; i < seq.steps.length; i++) {
    const a = seq.steps[i];
    if (i < seq.steps.length - 1) {
      const b = seq.steps[i + 1];
      assert.ok(a.tStart <= b.tStart && a.tEnd <= b.tEnd);
    }
    assert.ok(a.tStart < a.tEnd && a.tEnd <= 0.78 + 1e-12);
    if (!a.isFastener) {
      assert.ok(a.waveDepth >= prevStructWave, `wave inversion at ${a.key}: ${a.waveDepth} < ${prevStructWave}`);
      prevStructWave = a.waveDepth;
    } else {
      assert.ok(a.parentIds.length >= 1, `fastener ${a.key} missing parent`);
      for (const pid of a.parentIds) {
        const parent = seq.byKey.get(pid)!;
        assert.ok(parent.order < a.order, `fastener ${a.key} (${a.order}) before parent ${pid} (${parent.order})`);
      }
    }
  }

  const coreStep = seq.byKey.get('core_chassis')!;
  const gearStep = seq.byKey.get('internal_gear_00')!;
  const bracketStep = seq.byKey.get('bracket_00')!;
  const shellStep = seq.byKey.get('outer_shell_top')!;
  const boltStep = seq.byKey.get('m5_bolt_00')!;
  assert.equal(coreStep.stage, 'core');
  assert.equal(gearStep.stage, 'internal');
  assert.equal(bracketStep.stage, 'structure');
  assert.equal(shellStep.stage, 'shell');
  assert.equal(boltStep.stage, 'fastener');
  assert.equal(coreStep.waveDepth, 0);
  assert.ok(coreStep.order < gearStep.order);
  assert.ok(gearStep.order < bracketStep.order);
  assert.ok(bracketStep.order < shellStep.order);
  assert.ok(shellStep.order < boltStep.order);
  assert.equal(boltStep.screwTurns, 1.5);

  // Exact t = 0 (and clamped t = -5) pose matches knolling floor pose; t = 1 (and clamped t = 9) matches [0,0,0].
  const p0 = evaluateAssemblyPoseAt(seq, 0);
  const pNeg = evaluateAssemblyPoseAt(seq, -5);
  assert.deepEqual(pNeg, p0);
  for (const pose of p0) {
    const kp = layout.byKey.get(pose.key)!;
    assert.deepEqual(pose.translation, [...kp.knollTranslation]);
    assert.deepEqual(pose.rotationDeg, [...kp.knollRotDeg]);
    assert.equal(pose.progress, 0);
  }

  const p1 = evaluateAssemblyPoseAt(seq, 1);
  const pOver = evaluateAssemblyPoseAt(seq, 9);
  assert.deepEqual(pOver, p1);
  for (const pose of p1) {
    assert.deepEqual(pose.translation, [0, 0, 0]);
    assert.deepEqual(pose.rotationDeg, [0, 0, 0]);
    assert.equal(pose.progress, 1);
  }

  // Legacy 'arc' motionMode preserves exact parabolic lift peak at u = 0.5 and monotonic climb -> descent.
  const arcSeq = computeAssemblySequence(bodies, layout, { assembleEndT: 0.78, motionMode: 'arc' });
  assert.equal(arcSeq.motionMode, 'arc');
  const arcShell = arcSeq.byKey.get('outer_shell_top')!;
  const tMid = 0.5 * (arcShell.tStart + arcShell.tEnd);
  const midPose = evaluateAssemblyPoseAt(arcSeq, tMid).find((p) => p.key === arcShell.key)!;
  assert.ok(Math.abs(midPose.progress - 0.5) <= 1e-12);
  const expectedMidZ = 0.5 * arcShell.knollTranslation[2] + arcShell.liftArcMm;
  assert.ok(Math.abs(midPose.translation[2] - expectedMidZ) <= 1e-9);
  let prevLift = -1;
  for (let s = 0; s <= 10; s++) {
    const u = s * 0.05;
    const t = arcShell.tStart + u * (arcShell.tEnd - arcShell.tStart);
    const pose = evaluateAssemblyPoseAt(arcSeq, t).find((p) => p.key === arcShell.key)!;
    const lift = pose.translation[2] - arcShell.knollTranslation[2] * (1 - pose.progress);
    assert.ok(lift >= prevLift - 1e-12, `lift not monotonically rising at u=${u}`);
    prevLift = lift;
  }
  for (let s = 11; s <= 20; s++) {
    const u = s * 0.05;
    const t = arcShell.tStart + u * (arcShell.tEnd - arcShell.tStart);
    const pose = evaluateAssemblyPoseAt(arcSeq, t).find((p) => p.key === arcShell.key)!;
    const lift = pose.translation[2] - arcShell.knollTranslation[2] * (1 - pose.progress);
    assert.ok(lift <= prevLift + 1e-12, `lift not monotonically descending at u=${u}`);
    prevLift = lift;
  }

  // Camera transition: overhead knoll -> tracking assemble -> seamless 360° hero orbit closing at t = 1.
  const cam0 = evaluateAssemblyCameraAt(seq, 0);
  const camMid = evaluateAssemblyCameraAt(seq, 0.4);
  const camOrbitStart = evaluateAssemblyCameraAt(seq, 0.78);
  const camOrbitQuarter = evaluateAssemblyCameraAt(seq, 0.78 + 0.22 * 0.25);
  const camOrbitEnd = evaluateAssemblyCameraAt(seq, 1.0);
  assert.equal(cam0.phase, 'knoll');
  assert.equal(camMid.phase, 'assemble');
  assert.equal(camOrbitStart.phase, 'orbit');
  assert.equal(camOrbitEnd.phase, 'orbit');
  assert.ok(cam0.eye[2] > camOrbitStart.eye[2], 'knolling camera should be higher than hero orbit camera');
  assert.ok(Math.hypot(camOrbitEnd.eye[0] - camOrbitStart.eye[0], camOrbitEnd.eye[1] - camOrbitStart.eye[1], camOrbitEnd.eye[2] - camOrbitStart.eye[2]) <= 1e-9);
  assert.ok(Math.hypot(camOrbitQuarter.eye[0] - camOrbitStart.eye[0], camOrbitQuarter.eye[1] - camOrbitStart.eye[1]) > 10);
});

test('v2 contact-graph topology, thin-wall collision-free insertion axis, 2-stage linear slide, helical spin, and focus tracking', () => {
  // 1. Contact-graph order: base -> housing -> shaft -> bolt (bolt closer to origin & lower Z still waits for housing!)
  const chain: KnollingBodyInput[] = [
    makeBox('base_plate', 0, 0, 5, 100, 80, 10, { group: 'base' }),
    makeBox('side_housing', 40, 0, 30, 30, 40, 40, { group: 'housing' }),
    makeBox('drive_shaft', 75, 0, 30, 40, 10, 10, { group: 'shaft', mateAxis: [1, 0, 0] }),
    // Placed right at (26, 0, 12) touching side_housing (x=25..55, z=10..50) AND base_plate (z=0..10), closer to origin than housing!
    makeBox('mount_bolt', 22, 0, 14, 6, 6, 8, { isFastener: true, subassemblyId: 'housing_sub' }),
    // Disconnected body higher up falls back after connected component.
    makeBox('remote_bracket', 260, 0, 80, 20, 20, 20),
  ];
  const chainLayout = computeKnollingLayout(chain, { floorZ: 0, gapMm: 4 });
  const chainSeq = computeAssemblySequence(chain, chainLayout, { assembleEndT: 0.8 });

  const base = chainSeq.byKey.get('base_plate')!;
  const housing = chainSeq.byKey.get('side_housing')!;
  const shaft = chainSeq.byKey.get('drive_shaft')!;
  const bolt = chainSeq.byKey.get('mount_bolt')!;
  const remote = chainSeq.byKey.get('remote_bracket')!;
  assert.equal(base.waveDepth, 0);
  assert.equal(housing.waveDepth, 1);
  assert.equal(bolt.subassemblyId, 'housing_sub');
  assert.deepEqual(bolt.parentIds, ['side_housing'], 'fastener must attach to highest-depth touching parent');
  assert.ok(base.order < housing.order);
  assert.ok(housing.order < bolt.order);
  assert.ok(housing.order < shaft.order);
  assert.ok(remote.waveDepth > housing.waveDepth);

  // 2. 2-stage linear insertion slide for shaft across u ∈ [0.70, 0.99] (perpError < 1e-9, monotonic s).
  const ax = shaft.insertionAxis;
  let prevDist = Infinity;
  for (let i = 0; i <= 29; i++) {
    const u = 0.70 + i * 0.01;
    const t = shaft.tStart + u * (shaft.tEnd - shaft.tStart);
    const pose = evaluateAssemblyPoseAt(chainSeq, t).find((p) => p.key === 'drive_shaft')!;
    const proj = pose.translation[0] * ax[0] + pose.translation[1] * ax[1] + pose.translation[2] * ax[2];
    const px = pose.translation[0] - ax[0] * proj;
    const py = pose.translation[1] - ax[1] * proj;
    const pz = pose.translation[2] - ax[2] * proj;
    const perpError = Math.hypot(px, py, pz);
    assert.ok(perpError < 1e-9, `non-linear insertion at u=${u}: perpError=${perpError}`);
    assert.ok(proj >= -1e-9 && proj < prevDist, `distance not strictly decreasing at u=${u}: ${proj} vs ${prevDist}`);
    prevDist = proj;
    assert.deepEqual(pose.rotationDeg, [0, 0, 0]);
  }
  const shaftEnd = evaluateAssemblyPoseAt(chainSeq, shaft.tEnd).find((p) => p.key === 'drive_shaft')!;
  assert.deepEqual(shaftEnd.translation, [0, 0, 0]);
  assert.deepEqual(shaftEnd.rotationDeg, [0, 0, 0]);

  // 3. Fastener helical seating spin (1.5 turns = 540° -> 0°) around insertionAxis during [0.68, 1.0].
  assert.equal(bolt.screwTurns, 1.5);
  let prevSpin = Infinity;
  for (let i = 0; i <= 15; i++) {
    const u = 0.69 + i * 0.02;
    const t = bolt.tStart + u * (bolt.tEnd - bolt.tStart);
    const pose = evaluateAssemblyPoseAt(chainSeq, t).find((p) => p.key === 'mount_bolt')!;
    const spinMag = Math.hypot(pose.rotationDeg[0], pose.rotationDeg[1], pose.rotationDeg[2]);
    assert.ok(spinMag > 0 && spinMag < prevSpin, `spin not monotonically unwinding at u=${u}: ${spinMag} vs ${prevSpin}`);
    prevSpin = spinMag;
  }
  const boltAtEnd = evaluateAssemblyPoseAt(chainSeq, bolt.tEnd).find((p) => p.key === 'mount_bolt')!;
  assert.deepEqual(boltAtEnd.translation, [0, 0, 0]);
  assert.deepEqual(boltAtEnd.rotationDeg, [0, 0, 0]);

  // 4. Collision-free insertion axis in a 5-walled pocket (open ONLY on +Y, including a 0.5mm thin wall on -Y!).
  const pocket: KnollingBodyInput[] = [
    makeBox('floor_base', 0, 0, -5, 60, 60, 10),
    makeBox('wall_neg_x', -15, 0, 10, 10, 40, 20),
    makeBox('wall_pos_x', 15, 0, 10, 10, 40, 20),
    makeBox('wall_top_z', 0, 0, 25, 40, 40, 10),
    // Thin 0.5 mm wall blocking -Y at y = -22 (catches tunneling if discrete sampling were used!).
    makeBox('wall_thin_neg_y', 0, -22, 10, 20, 0.5, 20),
    makeBox('pocket_shaft', 0, 0, 10, 16, 36, 16, { mateAxis: [0, -1, 0] }),
  ];
  const pocketLayout = computeKnollingLayout(pocket, { floorZ: 0, gapMm: 4 });
  const pocketSeq = computeAssemblySequence(pocket, pocketLayout);
  const ps = pocketSeq.byKey.get('pocket_shaft')!;
  assert.deepEqual(ps.insertionAxis, [0, 1, 0], `expected open +Y axis, got ${JSON.stringify(ps.insertionAxis)}`);

  // 5. Dynamic focus tracking blends toward active zone during (0.14, assembleEndT) and settles onto asmTarget at assembleEndT.
  const camSettle = evaluateAssemblyCameraAt(chainSeq, 0.8);
  const camFocus = evaluateAssemblyCameraAt(chainSeq, 0.65);
  assert.equal(camSettle.phase, 'orbit');
  assert.equal(camFocus.phase, 'assemble');
  const asmCenter: [number, number, number] = [
    0.5 * (chainSeq.assembledBounds.min[0] + chainSeq.assembledBounds.max[0]),
    0.5 * (chainSeq.assembledBounds.min[1] + chainSeq.assembledBounds.max[1]),
    0.5 * (chainSeq.assembledBounds.min[2] + chainSeq.assembledBounds.max[2]),
  ];
  assert.ok(Math.hypot(camSettle.target[0] - asmCenter[0], camSettle.target[1] - asmCenter[1], camSettle.target[2] - asmCenter[2]) < 1e-9);
  assert.ok(camFocus.target.every(Number.isFinite));

  // 6. All-fastener edge case + explicit mate edges linking subassembly prefix.
  const onlyBolts = [makeBox('m4_bolt_a', 0, 0, 4, 6, 6, 8), makeBox('m4_bolt_b', 20, 0, 4, 6, 6, 8)];
  const boltsLayout = computeKnollingLayout(onlyBolts, { floorZ: 0, gapMm: 2 });
  const boltsSeq = computeAssemblySequence(onlyBolts, boltsLayout);
  assert.equal(boltsSeq.steps.length, 2);

  // Explicit mate links remote elevated part to base_plate with preferred axis.
  const mated = [
    makeBox('base_plate', 0, 0, 5, 40, 40, 10),
    makeBox('slider_blk', 80, 0, 14, 16, 16, 16),
  ];
  const matedLayout = computeKnollingLayout(mated, { floorZ: 0, gapMm: 4 });
  const matedSeq = computeAssemblySequence(mated, matedLayout, {
    mates: [{ bodyA: 'base_plate', bodyB: 'slider_blk', kind: 'slider', axis: [0, 1, 0] }],
  });
  const sl = matedSeq.byKey.get('slider_blk')!;
  assert.equal(sl.waveDepth, 1);
  assert.deepEqual(sl.parentIds, ['base_plate']);
  assert.deepEqual(sl.insertionAxis, [0, 1, 0]);

  // 7. Large focus_ring sandwiched between coaxial barrels is NOT classified as a fastener and slides along explicit mateAxis.
  const lens = [
    makeBox('camera_body', 0, -40, 25, 120, 40, 70),
    makeBox('rear_barrel', 0, -10, 25, 52, 20, 52),
    makeBox('focus_ring', 0, 10, 25, 56, 18, 56, { mateAxis: [0, 1, 0] }),
    makeBox('front_barrel', 0, 30, 25, 52, 20, 52),
    makeBox('small_retaining_ring', 0, 42, 25, 10, 2, 10),
  ];
  const lensLayout = computeKnollingLayout(lens, { floorZ: 0, gapMm: 4 });
  const lensSeq = computeAssemblySequence(lens, lensLayout, {
    mates: [{ bodyA: 'rear_barrel', bodyB: 'focus_ring', kind: 'revolute', axis: [0, 1, 0] }],
  });
  const focus = lensSeq.byKey.get('focus_ring')!;
  const smallRing = lensSeq.byKey.get('small_retaining_ring')!;
  assert.equal(focus.isFastener, false, 'large 56 mm focus_ring must not be classified as a fastener');
  assert.equal(smallRing.isFastener, true, 'small 10 mm retaining ring (<= 14% of 120 mm) should remain a fastener');
  assert.ok(Math.abs(focus.insertionAxis[1]) > 0.999 && Math.abs(focus.insertionAxis[2]) < 1e-6, `expected focus_ring to slide along Y mateAxis, got ${JSON.stringify(focus.insertionAxis)}`);
});

test('handles empty assembly, layFlat=false, and refuses invalid/non-finite/inverted/duplicate inputs', () => {
  const emptyLayout = computeKnollingLayout([], { floorZ: 2 });
  assert.equal(emptyLayout.placements.length, 0);
  const emptySeq = computeAssemblySequence([], emptyLayout);
  assert.deepEqual(evaluateAssemblyPoseAt(emptySeq, 0.5), []);
  const emptyCam = evaluateAssemblyCameraAt(emptySeq, 0.5);
  assert.ok(emptyCam.eye.every(Number.isFinite));

  const tall = [makeBox('tall', 0, 0, 50, 10, 20, 100)];
  const upright = computeKnollingLayout(tall, { layFlat: false });
  assert.deepEqual(upright.placements[0].knollRotDeg, [0, 0, 0]);
  assert.deepEqual(upright.placements[0].knollSize, [10, 20, 100]);
  const singleSeq = computeAssemblySequence(tall, upright);
  assert.equal(singleSeq.steps.length, 1);
  assert.deepEqual(evaluateAssemblyPoseAt(singleSeq, 1)[0].translation, [0, 0, 0]);

  assert.throws(() => computeKnollingLayout([makeBox('bad', NaN, 0, 0, 10, 10, 10)]), /finite/);
  assert.throws(() => computeKnollingLayout([makeBox('bad', 0, Infinity, 0, 10, 10, 10)]), /finite/);
  assert.throws(() => computeKnollingLayout([{ key: 'inv', bounds: { min: [10, 0, 0], max: [0, 10, 10] } }]), /inverted/);
  assert.throws(() => computeKnollingLayout([makeBox('dup', 0, 0, 0, 10, 10, 10), makeBox('dup', 20, 0, 0, 10, 10, 10)]), /Duplicate/);
  assert.throws(() => computeKnollingLayout(tall, { gapMm: -1 }), /gapMm/);
  assert.throws(() => computeKnollingLayout(tall, { floorZ: NaN }), /floorZ/);
  assert.throws(() => computeKnollingLayout(tall, { targetAspect: 0 }), /targetAspect/);
  assert.throws(() => computeKnollingLayout(tall, { maxRowWidthMm: -5 }), /maxRowWidthMm/);
  assert.throws(() => computeAssemblySequence(tall, upright, { assembleEndT: 0 }), /assembleEndT/);
  assert.throws(() => computeAssemblySequence(tall, upright, { assembleEndT: 1.2 }), /assembleEndT/);
  assert.throws(() => computeAssemblySequence(tall, upright, { liftArcMm: -1 }), /liftArcMm/);
  assert.throws(() => computeAssemblySequence(tall, upright, { motionMode: 'spiral' as never }), /motionMode/);
  assert.throws(() => computeAssemblySequence([{ ...tall[0], mateAxis: [NaN, 0, 1] }], upright), /finite/);
  assert.throws(() => computeAssemblySequence([{ ...tall[0], mateAxis: [0, 0, 0] }], upright), /non-zero/);
  assert.throws(() => computeAssemblySequence(tall, upright, { mates: [{ bodyA: 'tall', bodyB: 'tall', axis: [0, Infinity, 0] }] }), /finite/);
  const seq = computeAssemblySequence(tall, upright);
  assert.throws(() => evaluateAssemblyPoseAt(seq, NaN), /finite/);
  assert.throws(() => evaluateAssemblyCameraAt(seq, Infinity), /finite/);
  assert.throws(() => computeAssemblySequence([makeBox('missing', 0, 0, 0, 5, 5, 5)], upright), /missing from/);
});

test('rigidly attaches scale_ticks/text decals, anchors largest ground base at order 0, aligns coaxial X knobs, and excludes optical lenses from fasteners (#5882)', () => {
  const microscope: KnollingBodyInput[] = [
    // Deliberately put floating subassembly alphabetically BEFORE base_plate to catch alphabetical tie-break bugs.
    makeBox('b_barrel', 0, 22, 95, 16, 16, 26, { name: 'a_lenses_asm.obj_4.barrel' }),
    makeBox('b_lens', 0, 22, 80, 8, 8, 2, { name: 'a_lenses_asm.obj_4.tip_lens', transmission: 0.94 }),
    makeBox('b_cap', 0, 22, 130, 32, 32, 10, { name: 'head_asm.eyepiece_cap' }),
    makeBox('b_ticks', 0, 22, 130, 33, 33, 5, { name: 'head_asm.eyepiece_cap_ticks' }),
    makeBox('b_text', 0, 22, 135.2, 12, 6, 0.2, { name: 'head_asm.__text_decal_eyepiece_cap_0' }),
    makeBox('b_base', 0, 0, 9, 110, 140, 18, { name: 'z_stand.base_plate' }),
    makeBox('b_pillar', 0, -48, 68.2, 34, 28, 100, { name: 'z_stand.pillar' }),
    makeBox('b_knob_l', -23.2, -48, 56, 12, 28, 28, { name: 'knobs_asm.knob_l' }),
    makeBox('b_knob_fine', -34.4, -48, 56, 10, 18, 18, { name: 'knobs_asm.knob_l_fine' }),
  ];

  const layout = computeKnollingLayout(microscope, { floorZ: 0, gapMm: 6 });
  const seq = computeAssemblySequence(microscope, layout, { assembleEndT: 0.78 });

  // 1. Largest ground base (`base_plate`) MUST be order 0, waveDepth 0 (never floating barrel).
  const baseStep = seq.byKey.get('b_base')!;
  const pillarStep = seq.byKey.get('b_pillar')!;
  const barrelStep = seq.byKey.get('b_barrel')!;
  assert.equal(baseStep.order, 0);
  assert.equal(baseStep.waveDepth, 0);
  assert.ok(baseStep.order < pillarStep.order);
  assert.ok(pillarStep.order < barrelStep.order);

  // 2. scale_ticks & __text_decal_* stay rigidly welded to eyepiece_cap across every t in [0, 1].
  const capStep = seq.byKey.get('b_cap')!;
  const ticksStep = seq.byKey.get('b_ticks')!;
  const textStep = seq.byKey.get('b_text')!;
  assert.deepEqual(ticksStep.parentIds, ['b_cap']);
  assert.deepEqual(textStep.parentIds, ['b_cap']);
  assert.deepEqual(ticksStep.assembledCenter, capStep.assembledCenter);
  assert.deepEqual(textStep.assembledCenter, capStep.assembledCenter);
  assert.deepEqual(ticksStep.insertionAxis, capStep.insertionAxis);
  assert.equal(ticksStep.tStart, capStep.tStart);
  assert.equal(ticksStep.tEnd, capStep.tEnd);
  for (const t of [0, 0.25, 0.5, 0.7, 1]) {
    const poses = new Map(evaluateAssemblyPoseAt(seq, t).map((p) => [p.key, p]));
    assert.deepEqual(poses.get('b_ticks')!.translation, poses.get('b_cap')!.translation, `ticks drifted from cap at t=${t}`);
    assert.deepEqual(poses.get('b_ticks')!.rotationDeg, poses.get('b_cap')!.rotationDeg, `ticks rotated away from cap at t=${t}`);
    assert.deepEqual(poses.get('b_text')!.translation, poses.get('b_cap')!.translation, `text decal drifted from cap at t=${t}`);
    assert.deepEqual(poses.get('b_text')!.rotationDeg, poses.get('b_cap')!.rotationDeg, `text decal rotated away from cap at t=${t}`);
  }

  // 3. Coaxial side-mounted X-axis knobs MUST approach along [-1, 0, 0], NOT [0, 0, 1].
  const knobL = seq.byKey.get('b_knob_l')!;
  const knobFine = seq.byKey.get('b_knob_fine')!;
  assert.deepEqual(knobL.insertionAxis, [-1, 0, 0]);
  assert.deepEqual(knobFine.insertionAxis, [-1, 0, 0]);
  assert.ok(pillarStep.order < knobL.order && knobL.order < knobFine.order);

  // 4. Optical glass tip_lens (transmission=0.94) MUST NOT be classified as a fastener.
  const lensStep = seq.byKey.get('b_lens')!;
  assert.equal(lensStep.isFastener, false);
  assert.notEqual(lensStep.stage, 'fastener');
  assert.equal(lensStep.stage, 'internal');
});
