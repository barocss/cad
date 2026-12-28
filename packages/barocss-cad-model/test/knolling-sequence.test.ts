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

test('inside-out assembly sequence orders core -> internal -> structure -> shell -> fasteners with exact t=0/t=1 poses and smooth lift arc', () => {
  const bodies = buildSynthetic120Assembly();
  const layout = computeKnollingLayout(bodies, { floorZ: 0, gapMm: 5 });
  const seq = computeAssemblySequence(bodies, layout, { assembleEndT: 0.78 });
  assert.equal(seq.steps.length, 120);
  assert.equal(seq.assembleEndT, 0.78);

  // Strict non-decreasing stage order and strictly monotonic tStart/tEnd windows.
  for (let i = 0; i < seq.steps.length - 1; i++) {
    const a = seq.steps[i];
    const b = seq.steps[i + 1];
    assert.ok(a.stageIndex <= b.stageIndex, `stage inversion: ${a.key}(${a.stage}) before ${b.key}(${b.stage})`);
    assert.ok(a.tStart <= b.tStart && a.tEnd <= b.tEnd);
    assert.ok(a.tStart < a.tEnd && a.tEnd <= 0.78 + 1e-12);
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
  assert.ok(coreStep.order < gearStep.order);
  assert.ok(gearStep.order < bracketStep.order);
  assert.ok(bracketStep.order < shellStep.order);
  assert.ok(shellStep.order < boltStep.order);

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

  // Exact peak lift arc at each step's midpoint u = 0.5 and monotonic climb -> descent.
  const tMid = 0.5 * (shellStep.tStart + shellStep.tEnd);
  const midPose = evaluateAssemblyPoseAt(seq, tMid).find((p) => p.key === shellStep.key)!;
  assert.ok(Math.abs(midPose.progress - 0.5) <= 1e-12);
  const expectedMidZ = 0.5 * shellStep.knollTranslation[2] + shellStep.liftArcMm;
  assert.ok(Math.abs(midPose.translation[2] - expectedMidZ) <= 1e-9);
  let prevLift = -1;
  for (let s = 0; s <= 10; s++) {
    const u = s * 0.05; // 0..0.5
    const t = shellStep.tStart + u * (shellStep.tEnd - shellStep.tStart);
    const pose = evaluateAssemblyPoseAt(seq, t).find((p) => p.key === shellStep.key)!;
    const lift = pose.translation[2] - shellStep.knollTranslation[2] * (1 - pose.progress);
    assert.ok(lift >= prevLift - 1e-12, `lift not monotonically rising at u=${u}`);
    prevLift = lift;
  }
  for (let s = 11; s <= 20; s++) {
    const u = s * 0.05; // 0.55..1.0
    const t = shellStep.tStart + u * (shellStep.tEnd - shellStep.tStart);
    const pose = evaluateAssemblyPoseAt(seq, t).find((p) => p.key === shellStep.key)!;
    const lift = pose.translation[2] - shellStep.knollTranslation[2] * (1 - pose.progress);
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
  const seq = computeAssemblySequence(tall, upright);
  assert.throws(() => evaluateAssemblyPoseAt(seq, NaN), /finite/);
  assert.throws(() => evaluateAssemblyCameraAt(seq, Infinity), /finite/);
  assert.throws(() => computeAssemblySequence([makeBox('missing', 0, 0, 0, 5, 5, 5)], upright), /missing from/);
});
