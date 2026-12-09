import test from 'node:test';
import assert from 'node:assert/strict';
import { starterDoc } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { commands, type Ctx, type HandleSpec } from '../src/app/commands';

const REQUIRED_3D_HANDLED_COMMANDS = [
  // Core Solid & Profile
  'extrude',
  'thin-extrude',
  'revolve',
  'pipe',
  'hole',
  'fillet',
  'face-fillet',
  'face-thread',
  'chamfer',
  'shell',
  'draft',
  'offset-face',
  'transform-face',
  'rib',
  // Patterns
  'linear-feature-pattern',
  'rectangular-feature-pattern',
  'fill-feature-pattern',
  // Construction Planes
  'offset-plane',
  'plane-at-angle',
  'plane-along-path',
  'tangent-plane',
  // Plastic & Enclosure
  'mounting-boss',
  'lip-groove',
  'snap-fit',
  'vent',
  // Mesh & Print
  'hollow',
  'lattice',
  'split-bed',
  // Surface
  'surface-patch',
  'ruled-surface',
  'trim-surface',
  'extend-surface',
  'surface-emboss',
  'thicken',
  // Sheet Metal
  'sheet-plate',
  'sheet-profile',
  'sheet-flange',
  'sheet-corner-relief',
  'sheet-path-flange',
  'sheet-bead',
  'sheet-perforate',
  // Joinery, Frames & Weldments
  'tab-and-slot',
  'finger-joint',
  'dogbone',
  'frame',
  'frame-member',
  'gusset',
  'end-cap',
  'weld-bead',
  // Detail & Text
  'cell-grid',
  'cylindrical-wrap',
  'text',
  'text-relief',
  'profile-relief',
  // Mechanical Parts, Connectors, Mounts & Drives
  'shaft',
  'keyway',
  'retaining-ring',
  'sprocket',
  'pulley',
  'coupling',
  'gear-mesh',
  'gear-rack',
  'oring-gland',
  'connector',
  'mount',
  // Loft & Screw Turns
  'ruled-turn',
  'smooth-turn',
  'smooth-screw',
] as const;

function assertValidHandle(commandId: string, h: HandleSpec) {
  assert.ok(typeof h.key === 'string' && h.key.length > 0, `${commandId}: handle key must be non-empty`);
  assert.equal(h.at.length, 3, `${commandId}.${h.key}: at must be 3D`);
  assert.equal(h.dir.length, 3, `${commandId}.${h.key}: dir must be 3D`);
  assert.ok(h.at.every(Number.isFinite), `${commandId}.${h.key}: at must be finite`);
  assert.ok(h.dir.every(Number.isFinite), `${commandId}.${h.key}: dir must be finite`);
  const dLen = Math.hypot(h.dir[0], h.dir[1], h.dir[2]);
  assert.ok(dLen > 1e-4, `${commandId}.${h.key}: dir must be non-zero (got ${dLen})`);
  if (h.arc) {
    assert.ok(h.arc.centre.every(Number.isFinite), `${commandId}.${h.key}: arc.centre must be finite`);
    assert.ok(h.arc.axis.every(Number.isFinite), `${commandId}.${h.key}: arc.axis must be finite`);
    assert.ok(h.arc.from.every(Number.isFinite), `${commandId}.${h.key}: arc.from must be finite`);
    // arc.from must be a 3D world start POINT on the arc (r0 = from - centre), never a unit direction vector.
    const rx = h.arc.from[0] - h.arc.centre[0];
    const ry = h.arc.from[1] - h.arc.centre[1];
    const rz = h.arc.from[2] - h.arc.centre[2];
    const rLen = Math.hypot(rx, ry, rz);
    assert.ok(rLen > 1e-2, `${commandId}.${h.key}: arc.from must be offset from arc.centre (radius=${rLen})`);
    const axLen = Math.hypot(h.arc.axis[0], h.arc.axis[1], h.arc.axis[2]) || 1;
    const cosAngle = Math.abs((rx * h.arc.axis[0] + ry * h.arc.axis[1] + rz * h.arc.axis[2]) / (rLen * axLen));
    assert.ok(cosAngle < 0.25, `${commandId}.${h.key}: arc.from - arc.centre must be perpendicular to arc.axis (|cos|=${cosAngle})`);
  }
}

test('all 68 core interactive modeling, sheet, frame, mechanical, and loft-turn commands expose handles()', () => {
  assert.equal(REQUIRED_3D_HANDLED_COMMANDS.length, 68);
  const missing: string[] = [];
  for (const id of REQUIRED_3D_HANDLED_COMMANDS) {
    const cmd = commands.find(c => c.id === id);
    if (!cmd) {
      missing.push(`${id} (not registered)`);
    } else if (typeof cmd.handles !== 'function') {
      missing.push(`${id} (missing handles())`);
    }
  }
  assert.deepEqual(missing, [], `Commands missing 3D viewport handles: ${missing.join(', ')}`);
});

test('all available 3D-handled commands on starter Bracket-01 emit finite, non-degenerate HandleSpecs matching declared fields', () => {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 1);

  const topFace = ev.bodies[0].mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.9);
  const topEdge = ev.bodies[0].mesh.edges.find(e => e.straight && e.names.some(n => n.includes('top')));
  assert.ok(topFace && topEdge);
  const topEdgeIdx = ev.bodies[0].mesh.edges.indexOf(topEdge);

  const contexts: readonly Ctx[] = [
    { doc, bodies: ev.bodies, selection: { bodies: [0], faces: [], edges: [], sketches: [] } },
    { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: topFace.index }], edges: [], sketches: [] } },
    { doc, bodies: ev.bodies, selection: { bodies: [], faces: [], edges: [{ body: 0, edge: topEdgeIdx }], sketches: [] } },
  ];

  let checkedHandles = 0;
  for (const id of REQUIRED_3D_HANDLED_COMMANDS) {
    const cmd = commands.find(c => c.id === id);
    if (!cmd?.handles || !cmd.defaults || !cmd.fields) continue;
    for (const ctx of contexts) {
      if (!cmd.available(ctx).ok) continue;
      const values = cmd.defaults(ctx);
      const fieldKeys = new Set(cmd.fields(ctx, values).map(f => f.key));
      const hs = cmd.handles(ctx, values);
      for (const h of hs) {
        assertValidHandle(id, h);
        assert.ok(fieldKeys.has(h.key), `${id}: handle key "${h.key}" must exist in fields()`);
        if (h.pair) {
          assert.ok(fieldKeys.has(h.pair.key), `${id}: handle pair.key "${h.pair.key}" must exist in fields()`);
        }
        if (h.flipOnZero) {
          assert.ok(fieldKeys.has(h.flipOnZero.key), `${id}: handle flipOnZero.key "${h.flipOnZero.key}" must exist in fields()`);
        }
        checkedHandles++;
      }
    }
  }
  assert.ok(checkedHandles >= 20, `expected at least 20 live HandleSpecs verified on Bracket-01, got ${checkedHandles}`);
});

test('shaft, keyway, and loft-turn commands emit valid 3D handles and shaft avoids origin overlap', () => {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 1);
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [] } };

  // Shaft places beside Bracket-01 (not overlapping origin) and exposes XY puck + 3 step diameters + 3 step lengths = 7 handles
  const shaftCmd = commands.find(c => c.id === 'shaft')!;
  const shaftVals = shaftCmd.defaults!(ctx);
  assert.ok(Number(shaftVals.x) > ev.bodies[0].mesh.bounds.max[0], `expected shaft default x beside Bracket-01, got ${shaftVals.x}`);
  const shaftHandles = shaftCmd.handles!(ctx, shaftVals);
  assert.equal(shaftHandles.length, 7);
  for (const h of shaftHandles) assertValidHandle('shaft', h);

  // Keyway on Bracket-01's cylindrical hole bore exposes depth (t2) + angle arc handles
  const boreFace = ev.bodies[0].mesh.faces.find(f => f.exact?.kind === 'cylinder');
  assert.ok(boreFace, 'expected cylindrical bore on starter Bracket-01');
  const boreCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: boreFace.index }], edges: [], sketches: [] } };
  const keywayCmd = commands.find(c => c.id === 'keyway')!;
  assert.ok(keywayCmd.available(boreCtx).ok);
  const keywayHandles = keywayCmd.handles!(boreCtx, keywayCmd.defaults!(boreCtx));
  assert.deepEqual(keywayHandles.map(h => h.key), ['t2', 'angle']);
  for (const h of keywayHandles) assertValidHandle('keyway', h);

  // Ruled turn, Smooth turn, and Smooth screw on a standalone rectangular sketch expose height/pitch + angle arc
  const rectDoc = { ...doc, nodes: [{ kind: 'sketch' as const, profile: 'rectangle' as const, min: [10, 10] as [number, number], max: [30, 20] as [number, number] }] };
  const rectCtx: Ctx = { doc: rectDoc, bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [0] } };
  for (const id of ['ruled-turn', 'smooth-turn', 'smooth-screw'] as const) {
    const cmd = commands.find(c => c.id === id)!;
    assert.ok(cmd.available(rectCtx).ok, `${id} should be available on standalone rectangle sketch`);
    const hs = cmd.handles!(rectCtx, cmd.defaults!(rectCtx));
    assert.equal(hs.length, 2, `${id} should expose 2 handles`);
    assert.ok(hs.some(h => h.key === 'angle' && !!h.arc), `${id} should expose angle arc handle`);
    for (const h of hs) assertValidHandle(id, h);
  }

  // Pipe on a standalone closed sketch exposes h, h2, bend (outer elbow), and bendAngle rotational arc
  const pipeCmd = commands.find(c => c.id === 'pipe')!;
  assert.ok(pipeCmd.available(rectCtx).ok, 'pipe should be available on standalone closed rectangle sketch');
  const pipeHandles = pipeCmd.handles!(rectCtx, pipeCmd.defaults!(rectCtx));
  assert.deepEqual(pipeHandles.map(h => h.key), ['h', 'h2', 'bend', 'bendAngle']);
  assert.ok(pipeHandles[3].arc, 'pipe bendAngle must expose an arc handle');
  for (const h of pipeHandles) assertValidHandle('pipe', h);

  // #2122 Frame, Structural member, and Gusset expose valid 3D handles and click-to-place
  const frameCmd = commands.find(c => c.id === 'frame')!;
  const frameDefaults = frameCmd.defaults!(ctx);
  const frameHandles = frameCmd.handles!(ctx, frameDefaults);
  assert.deepEqual(frameHandles.map(h => h.key), ['x', 'W', 'D', 'H']);
  for (const h of frameHandles) assertValidHandle('frame', h);
  const flatFrameHandles = frameCmd.handles!(ctx, { ...frameDefaults, skeleton: 'rectangle' });
  assert.deepEqual(flatFrameHandles.map(h => h.key), ['x', 'W', 'D']);
  const placedFrame = frameCmd.place!(frameDefaults, [120, 45, 0]);
  assert.equal(placedFrame.x, 120);
  assert.equal(placedFrame.y, 45);

  const memberCmd = commands.find(c => c.id === 'frame-member')!;
  const memberDefaults = memberCmd.defaults!(ctx);
  const memberHandles = memberCmd.handles!(ctx, memberDefaults);
  assert.deepEqual(memberHandles.map(h => h.key), ['x0', 'x1', 'z1', 'roll']);
  assert.ok(memberHandles[3].arc, 'frame-member roll must expose an arc handle');
  for (const h of memberHandles) assertValidHandle('frame-member', h);
  const placedMember = memberCmd.place!(memberDefaults, [100, 20, 5]);
  assert.equal(placedMember.x0, 100);
  assert.equal(placedMember.y1, 320);

  // Build an L-frame and select both meeting members to verify Gusset l1/l2/t handles
  const lFrameDoc = frameCmd.build!(ctx, { ...frameDefaults, skeleton: 'l', W: 300, D: 300 });
  const lEv = evaluateDoc(lFrameDoc, 0);
  assert.ok(lEv.ok && lEv.bodies.length >= 2);
  const frameBodyIdxs = lEv.bodies.map((b, i) => ({ b, i })).filter(x => x.b.ref && lFrameDoc.nodes[x.b.ref.node]?.kind === 'frame').map(x => x.i);
  assert.equal(frameBodyIdxs.length, 2);
  const gussetCtx: Ctx = { doc: lFrameDoc, bodies: lEv.bodies, selection: { bodies: frameBodyIdxs, faces: [], edges: [], sketches: [] } };
  const gussetCmd = commands.find(c => c.id === 'gusset')!;
  assert.ok(gussetCmd.available(gussetCtx).ok, 'gusset should be available on two meeting L-frame members');
  const gussetHandles = gussetCmd.handles!(gussetCtx, gussetCmd.defaults!(gussetCtx));
  assert.deepEqual(gussetHandles.map(h => h.key), ['l1', 'l2', 't']);
  for (const h of gussetHandles) assertValidHandle('gusset', h);

  // #2126 Extend surface 3D handle tracks actual (u,v) boundary of a Ruled surface instead of guessing world +X
  const topBackEdgeIdx = ev.bodies[0].mesh.edges.findIndex(e => e.straight && e.names.some(n => n.includes('top')));
  assert.ok(topBackEdgeIdx >= 0);
  const ruledCmd = commands.find(c => c.id === 'ruled-surface')!;
  const ruledCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [], edges: [{ body: 0, edge: topBackEdgeIdx }], sketches: [] } };
  const ruledDoc = ruledCmd.build!(ruledCtx, { ...ruledCmd.defaults!(ruledCtx), length: 20 });
  const ruledEv = evaluateDoc(ruledDoc, 0);
  assert.ok(ruledEv.ok);
  const sheetIdx = ruledEv.bodies.findIndex(b => b.topology?.kind === 'sheet');
  assert.ok(sheetIdx >= 0, 'expected open sheet body from Ruled surface');
  const sheet = ruledEv.bodies[sheetIdx];
  assert.ok(sheet.mesh.sheetBoundaries, 'expected exact sheetBoundaries metadata on evaluated open sheet mesh');

  const extendCmd = commands.find(c => c.id === 'extend-surface')!;
  const extendCtx: Ctx = { doc: ruledDoc, bodies: ruledEv.bodies, selection: { bodies: [sheetIdx], faces: [], edges: [], sketches: [] } };
  for (const side of ['u-min', 'u-max', 'v-min', 'v-max'] as const) {
    const extVals = { ...extendCmd.defaults!(extendCtx), side, distance: 10 };
    const extHandles = extendCmd.handles!(extendCtx, extVals);
    assert.equal(extHandles.length, 1);
    assertValidHandle('extend-surface', extHandles[0]);
    const extDoc = extendCmd.build!(extendCtx, extVals);
    const extEv = evaluateDoc(extDoc, 0);
    assert.ok(extEv.ok, `extend-surface ${side} should evaluate cleanly`);
    const extBody = extEv.bodies.find(b => b.ref?.node === extDoc.nodes.length - 1)!;
    const tip = extHandles[0].at;
    const b = extBody.mesh.bounds;
    // Handle tip must lie within 1 mm of the actual extended sheet bounding box (never detached on the opposite side).
    assert.ok(
      tip[0] >= b.min[0] - 1 && tip[0] <= b.max[0] + 1
      && tip[1] >= b.min[1] - 1 && tip[1] <= b.max[1] + 1
      && tip[2] >= b.min[2] - 1 && tip[2] <= b.max[2] + 1,
      `extend-surface (${side}) handle tip ${JSON.stringify(tip)} must sit on actual extended bounds ${JSON.stringify(b)}`,
    );
  }

  // #2126 Connector and Mount expose valid 3D face handles
  const topFace = ev.bodies[0].mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.9)!;
  const faceCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: topFace.index }], edges: [], sketches: [] } };
  const connCmd = commands.find(c => c.id === 'connector')!;
  const connHandles = connCmd.handles!(faceCtx, { row: '', u: 0, v: 0, rot: 0 });
  assert.deepEqual(connHandles.map(h => h.key), ['u', 'rot']);
  assert.ok(connHandles[1].arc, 'connector rot must expose an arc handle');
  for (const h of connHandles) assertValidHandle('connector', h);

  const mountCmd = commands.find(c => c.id === 'mount')!;
  const mountHandles = mountCmd.handles!(faceCtx, mountCmd.defaults!(faceCtx));
  assert.deepEqual(mountHandles.map(h => h.key), ['x']);
  assert.equal(mountHandles[0].pair?.key, 'y');
  for (const h of mountHandles) assertValidHandle('mount', h);

  // #2138 Face fillet, Thread, Tangent plane, Cut patterns, and Finger joint expose valid 3D handles
  const sideFace = ev.bodies[0].mesh.faces.find(f => f.kind === 'plane' && Math.abs(f.normal[2]) < 0.1)!;
  const twoFaceCtx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: topFace.index }, { body: 0, face: sideFace.index }], edges: [], sketches: [] },
  };
  const faceFilletCmd = commands.find(c => c.id === 'face-fillet')!;
  assert.ok(faceFilletCmd.available(twoFaceCtx).ok);
  const ffHandles = faceFilletCmd.handles!(twoFaceCtx, faceFilletCmd.defaults!(twoFaceCtx));
  assert.deepEqual(ffHandles.map(h => h.key), ['r']);
  for (const h of ffHandles) assertValidHandle('face-fillet', h);

  const curvedFace = ev.bodies[0].mesh.faces.find(f => f.kind === 'curved' && !!f.radius);
  if (curvedFace) {
    const roundCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: curvedFace.index }], edges: [], sketches: [] } };
    const threadCmd = commands.find(c => c.id === 'face-thread')!;
    if (threadCmd.available(roundCtx).ok) {
      const thHandles = threadCmd.handles!(roundCtx, threadCmd.defaults!(roundCtx));
      assert.deepEqual(thHandles.map(h => h.key), ['len']);
      for (const h of thHandles) assertValidHandle('face-thread', h);
    }
    const tpCmd = commands.find(c => c.id === 'tangent-plane')!;
    const tpDefaults = { ...tpCmd.defaults!(roundCtx), mode: 'angle' };
    const tpHandles = tpCmd.handles!(roundCtx, tpDefaults);
    assert.deepEqual(tpHandles.map(h => h.key), ['angleDeg']);
    assert.ok(tpHandles[0].arc, 'tangent-plane angleDeg must expose an arc handle');
    for (const h of tpHandles) assertValidHandle('tangent-plane', h);
    // #2142 worldPlane arc.from must remain strictly invariant across live angle updates so ownsWorldAngleDrag stays true
    const tpMoved = tpCmd.handles!(roundCtx, { ...tpDefaults, angleDeg: 45 });
    assert.deepEqual(tpMoved[0].arc, tpHandles[0].arc, 'tangent-plane worldPlane arc must not shift when angleDeg changes');
  }

  // #2142 plane-at-angle and sheet-profile worldPlane arc.from must remain invariant across live angle updates
  const paaCmd = commands.find(c => c.id === 'plane-at-angle')!;
  const paaCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [], edges: [{ body: 0, edge: topBackEdgeIdx }], sketches: [] } };
  const paaDefaults = paaCmd.defaults!(paaCtx);
  const paaBefore = paaCmd.handles!(paaCtx, paaDefaults);
  const paaAfter = paaCmd.handles!(paaCtx, { ...paaDefaults, angleDeg: Number(paaDefaults.angleDeg ?? 45) + 30 });
  assert.equal(paaBefore.length, 1);
  assert.deepEqual(paaAfter[0].arc, paaBefore[0].arc, 'plane-at-angle worldPlane arc must not shift when angleDeg changes');

  const spCmd = commands.find(c => c.id === 'sheet-profile')!;
  const spDefaults = { ...spCmd.defaults!(faceCtx), shape: 'l', angle: 90 };
  const spBefore = spCmd.handles!(faceCtx, spDefaults).find(h => h.key === 'angle');
  const spAfter = spCmd.handles!(faceCtx, { ...spDefaults, angle: 120 }).find(h => h.key === 'angle');
  assert.ok(spBefore?.arc && spAfter?.arc);
  assertValidHandle('sheet-profile', spBefore);
  assert.deepEqual(spAfter.arc, spBefore.arc, 'sheet-profile worldPlane arc must not shift when angle changes');

  // Cut patterns & Finger joint handles on body contexts
  const bodyCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [0], faces: [], edges: [], sketches: [] } };
  const linPatCmd = commands.find(c => c.id === 'linear-feature-pattern')!;
  const linHandles = linPatCmd.handles!(bodyCtx, linPatCmd.defaults!(bodyCtx));
  assert.deepEqual(linHandles.map(h => h.key), ['spacing']);
  for (const h of linHandles) assertValidHandle('linear-feature-pattern', h);

  const rectPatCmd = commands.find(c => c.id === 'rectangular-feature-pattern')!;
  const rectHandles = rectPatCmd.handles!(bodyCtx, rectPatCmd.defaults!(bodyCtx));
  assert.deepEqual(rectHandles.map(h => h.key), ['spacing', 'spacing2']);
  for (const h of rectHandles) assertValidHandle('rectangular-feature-pattern', h);

  const fillPatCmd = commands.find(c => c.id === 'fill-feature-pattern')!;
  const fillHandles = fillPatCmd.handles!(bodyCtx, fillPatCmd.defaults!(bodyCtx));
  assert.deepEqual(fillHandles.map(h => h.key), ['anchorX', 'spacing', 'spacing2']);
  assert.equal(fillHandles[0].pair?.key, 'anchorY');
  for (const h of fillHandles) assertValidHandle('fill-feature-pattern', h);

  const twoBodyCtx: Ctx = { doc, bodies: [ev.bodies[0], ev.bodies[0]], selection: { bodies: [0, 1], faces: [], edges: [], sketches: [] } };
  const fjCmd = commands.find(c => c.id === 'finger-joint')!;
  const fjCountHandles = fjCmd.handles!(twoBodyCtx, fjCmd.defaults!(twoBodyCtx));
  assert.deepEqual(fjCountHandles.map(h => h.key), ['fingerCount']);
  for (const h of fjCountHandles) assertValidHandle('finger-joint', h);
  const fjWidthHandles = fjCmd.handles!(twoBodyCtx, { ...fjCmd.defaults!(twoBodyCtx), mode: 'width' });
  assert.deepEqual(fjWidthHandles.map(h => h.key), ['fingerWidth']);
  for (const h of fjWidthHandles) assertValidHandle('finger-joint', h);
});

test('#2154 ruled-surface emits valid 3D handle on circular hole edge and surface-patch emits bulge handle', () => {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 1);
  const body = ev.bodies[0];
  const circleEdgeIdx = body.mesh.edges.findIndex(e => !e.straight);
  assert.ok(circleEdgeIdx >= 0, 'expected a circular hole edge on starter Bracket-01');

  const circleEdgeCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [], edges: [{ body: 0, edge: circleEdgeIdx }], sketches: [] } };
  const ruledCmd = commands.find(c => c.id === 'ruled-surface')!;
  const ruledNormalHandles = ruledCmd.handles!(circleEdgeCtx, ruledCmd.defaults!(circleEdgeCtx));
  assert.equal(ruledNormalHandles.length, 1, 'Ruled surface must emit length handle on circular hole edge');
  assert.equal(ruledNormalHandles[0].key, 'length');
  assertValidHandle('ruled-surface', ruledNormalHandles[0]);

  const ruledTanHandles = ruledCmd.handles!(circleEdgeCtx, { ...ruledCmd.defaults!(circleEdgeCtx), directionMode: 'tangent' });
  assert.equal(ruledTanHandles.length, 1, 'Ruled surface tangent mode must emit length handle on circular hole edge');
  assertValidHandle('ruled-surface', ruledTanHandles[0]);

  const topFace = body.mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.9)!;
  const patchCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: topFace.index }], edges: [], sketches: [] } };
  const patchCmd = commands.find(c => c.id === 'surface-patch')!;
  const patchHandles = patchCmd.handles!(patchCtx, { ...patchCmd.defaults!(patchCtx), bulge: 0.5 });
  assert.equal(patchHandles.length, 1, 'Surface patch must emit bulge handle');
  assert.equal(patchHandles[0].key, 'bulge');
  assertValidHandle('surface-patch', patchHandles[0]);
});

test('#2328 Wave 11-13 features emit valid 3D handles (subd-cylinder, non-uniform scale, two-sided extrude/revolve, emboss puck, sheet-hem)', () => {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 1);
  const body = ev.bodies[0];
  const topFace = body.mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.9)!;
  const emptyCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  const bodyCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [0], faces: [], edges: [], sketches: [] } };
  const faceCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: topFace.index }], edges: [], sketches: [] } };

  // SubD Cylinder: x/y placement + r radius + h height
  const subdCylCmd = commands.find(c => c.id === 'subd-cylinder')!;
  const subdCylHandles = subdCylCmd.handles!(emptyCtx, subdCylCmd.defaults!(emptyCtx));
  assert.deepEqual(subdCylHandles.map(h => h.key), ['x', 'r', 'h']);
  assert.equal(subdCylHandles[0].pair?.key, 'y');
  for (const h of subdCylHandles) assertValidHandle('subd-cylinder', h);

  // Scale non-uniform: sx, sy, sz independent axis handles
  const scaleCmd = commands.find(c => c.id === 'scale')!;
  const scaleNonUniform = scaleCmd.handles!(bodyCtx, { ...scaleCmd.defaults!(bodyCtx), mode: 'non-uniform', sx: 1.5, sy: 1.2, sz: 0.8 });
  assert.deepEqual(scaleNonUniform.map(h => h.key), ['sx', 'sy', 'sz']);
  for (const h of scaleNonUniform) assertValidHandle('scale', h);

  // Extrude Two-sided: h + h2 opposing handles
  const rectDoc = { ...doc, nodes: [{ kind: 'sketch' as const, profile: 'rectangle' as const, min: [10, 10] as [number, number], max: [30, 20] as [number, number] }] };
  const rectCtx: Ctx = { doc: rectDoc, bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [0] } };
  const extCmd = commands.find(c => c.id === 'extrude')!;
  const extTwoSided = extCmd.handles!(rectCtx, { ...extCmd.defaults!(rectCtx), direction: 'two-sided', h: 12, h2: 6 });
  assert.deepEqual(extTwoSided.map(h => h.key), ['h', 'h2']);
  for (const h of extTwoSided) assertValidHandle('extrude', h);

  // Revolve Symmetric (scale: 2) & Two-sided (deg + deg2 opposing arc handles)
  const revCmd = commands.find(c => c.id === 'revolve')!;
  const revSym = revCmd.handles!(rectCtx, { ...revCmd.defaults!(rectCtx), direction: 'symmetric', deg: 180 });
  assert.ok(revSym.some(h => h.key === 'deg' && h.arc && h.scale === 2));
  for (const h of revSym) assertValidHandle('revolve', h);
  const revTwo = revCmd.handles!(rectCtx, { ...revCmd.defaults!(rectCtx), direction: 'two-sided', deg: 90, deg2: 45 });
  assert.ok(revTwo.some(h => h.key === 'deg' && h.arc) && revTwo.some(h => h.key === 'deg2' && h.arc));
  for (const h of revTwo) assertValidHandle('revolve', h);

  // Surface Emboss: depth arrow + textX/textY 2D origin puck
  const embCmd = commands.find(c => c.id === 'surface-emboss')!;
  const embHandles = embCmd.handles!(faceCtx, embCmd.defaults!(faceCtx));
  assert.ok(embHandles.some(h => h.key === 'depth') && embHandles.some(h => h.key === 'textX' && h.pair?.key === 'textY'));
  for (const h of embHandles) assertValidHandle('surface-emboss', h);

  // Sheet Metal Hem: Open, Closed, Teardrop, Rolled 3D handles on a sheet-base edge
  const sheetDoc = {
    ...doc,
    nodes: [
      { kind: 'sketch' as const, profile: 'rectangle' as const, min: [0, 0] as [number, number], max: [80, 50] as [number, number] },
      { kind: 'sheet-base' as const, sketch: 0, thickness: 1.5, bendRadius: 2, kFactor: 0.5 },
    ],
  };
  const sheetEv = evaluateDoc(sheetDoc, 1);
  assert.ok(sheetEv.ok && sheetEv.bodies.length === 1);
  const sheetEdgeIdx = sheetEv.bodies[0].mesh.edges.findIndex(e => e.straight && e.names.some(n => n.includes('.top')));
  assert.ok(sheetEdgeIdx >= 0);
  const hemCtx: Ctx = { doc: sheetDoc, bodies: sheetEv.bodies, selection: { bodies: [], faces: [], edges: [{ body: 0, edge: sheetEdgeIdx }], sketches: [] } };
  const hemCmd = commands.find(c => c.id === 'sheet-hem')!;
  for (const hemType of ['open', 'closed', 'teardrop', 'rolled'] as const) {
    const hs = hemCmd.handles!(hemCtx, { ...hemCmd.defaults!(hemCtx), hemType });
    assert.ok(hs.length >= 1, `sheet-hem ${hemType} must emit at least one 3D handle`);
    for (const h of hs) assertValidHandle(`sheet-hem:${hemType}`, h);
  }
});
