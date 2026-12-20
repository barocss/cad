import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { commandById, type Ctx } from '../src/app/commands';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps, type BodyResult } from '../src/engine/evaluate';

function bodiesOf(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.detail ?? ''}`);
  return res.bodies;
}

function faceNamed(body: BodyResult, name: string): number {
  const idx = body.mesh.faces.findIndex(f => f.name.split('+').includes(name));
  assert.ok(idx >= 0, `expected face ${name}`);
  return idx;
}

function assertAllStrictValid(doc: StudioDoc, label: string): ReturnType<typeof partBreps> {
  const outputs = partBreps(doc);
  assert.ok(outputs.length >= 1, `${label}: expected at least 1 output body`);
  for (const out of outputs) {
    const strict = checkBrep(out.brep, { strict: true });
    assert.ok(strict.valid, `${label} (${out.key}) failed checkBrep({ strict: true }): ${strict.issues.join('; ')}`);
  }
  return outputs;
}

test('#3571 (1): Box flat side face → 90° Revolve (Join elbow) builds exact strict B-Rep solid on first preview', () => {
  // Centered 20×20×20 box: its +X face spans local u ∈ [-10, 10], v ∈ [0, 20] — u=0 would bisect the face!
  const boxDoc = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] }),
    { kind: 'extrude', sketch: 0, height: 20 },
  );
  const bodies = bodiesOf(boxDoc);
  const sideIdx = bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[0] > 0.99);
  assert.ok(sideIdx >= 0, 'expected +X planar side face');

  const ctx: Ctx = { doc: boxDoc, bodies, selection: { faces: [{ body: 0, face: sideIdx }], edges: [], bodies: [] } };
  const cmd = commandById('revolve')!;

  assert.equal(cmd.available(ctx).ok, true, 'Revolve must be available on a single planar face');
  const defs = cmd.defaults!(ctx);
  assert.equal(defs.axis, 'y');
  assert.equal(defs.axisOffset, -10, 'default axis must sit on the boundary edge u=-10 rather than bisecting u=0');
  assert.equal(defs.deg, 90);
  assert.equal(defs.op, 'join');

  // Steps & 3D handles work cleanly for picked face
  const steps = cmd.steps!(ctx, defs);
  assert.equal(steps[0].text, 'the picked face');
  assert.equal(steps[0].done, true);
  const handles = cmd.handles!(ctx, defs);
  assert.ok(handles.some(h => h.key === 'axisOffset'), 'expected axisOffset drag handle');
  assert.ok(handles.some(h => h.key === 'deg' && h.arc), 'expected deg arc handle');

  // First preview build with defaults immediately builds a valid 90° joined elbow solid
  const built = cmd.build!(ctx, defs);
  assert.equal(built.nodes[2].kind, 'sketch', 'must emit extracted face sketch before revolve');
  assert.equal(built.nodes[3].kind, 'revolve');
  assert.equal(built.nodes[4].kind, 'union');

  const outputs = assertAllStrictValid(built, 'Box +X side face 90° Join elbow');
  assert.equal(outputs.length, 1);
  // Box volume (20*20*20 = 8000) + quarter cylinder (1/4 * π * R^2 * h = 1/4 * π * 20^2 * 20 = 2000π)
  const expectedVol = 8000 + 2000 * Math.PI;
  const vol = brepMassProperties(outputs[0].brep, 1).volume;
  assert.ok(
    Math.abs(vol - expectedVol) / expectedVol < 1e-4,
    `expected joined elbow volume ~${expectedVol.toFixed(2)}, got ${vol.toFixed(2)}`,
  );
});

test('#3571 (2): Flat top face with Hole (Bracket-style plate) → Revolve 90° / 180° / 360° (New Body & Join) preserves hole cleanly', () => {
  // Centered 40×24×8 plate with Ø10 through-hole at center (0, 0)
  let plateDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-20, -12], max: [20, 12] });
  plateDoc = withNode(plateDoc, { kind: 'extrude', sketch: 0, height: 8 });
  plateDoc = withNode(plateDoc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [0, 0], radius: 5 });

  const bodies = bodiesOf(plateDoc);
  const topIdx = faceNamed(bodies[0], 'n1.top');
  const ctx: Ctx = { doc: plateDoc, bodies, selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [] } };
  const cmd = commandById('revolve')!;

  assert.equal(cmd.available(ctx).ok, true);
  const defs = cmd.defaults!(ctx);
  assert.equal(defs.axis, 'y');
  assert.equal(defs.axisOffset, -20, 'safe axis must sit on outer edge x=-20, clearing center hole');

  // Verify fields expose Join, New, Cut, and Intersect
  const opField = cmd.fields!(ctx, defs).find(f => f.key === 'op');
  assert.ok(opField?.kind === 'choice');
  assert.deepEqual(opField.options.map(o => o.value), ['join', 'new', 'cut', 'intersect']);

  // Pappus volume of the revolved holed face around x = -20:
  // Outer rect: width 40 (centroid distance R=20 from x=-20), height 24 → 2π * R * A_rect * (deg/360)
  // Hole circle: radius 5 centered at (0,0) (centroid distance R=20 from x=-20) → 2π * 20 * (π * 25) * (deg/360)
  const plateVol = (40 * 24 - Math.PI * 25) * 8;
  const fullRevVol = 2 * Math.PI * 20 * (40 * 24 - Math.PI * 25);

  for (const deg of [90, 180, 360] as const) {
    const newDoc = cmd.build!(ctx, { ...defs, deg, op: 'new' });
    const newOutputs = assertAllStrictValid(newDoc, `Holed top face ${deg}° New Body`);
    assert.equal(newOutputs.length, 2, 'New Body must keep original plate + revolved body');
    const revVol = brepMassProperties(newOutputs[1].brep, 1).volume;
    const expectedRev = fullRevVol * (deg / 360);
    assert.ok(
      Math.abs(revVol - expectedRev) / expectedRev < 2e-3,
      `${deg}° New Body expected vol ~${expectedRev.toFixed(1)}, got ${revVol.toFixed(1)}`,
    );
  }

  // Join on 90° and 180° (sweeping cleanly outward from top face into +Z)
  for (const deg of [90, 180] as const) {
    const joinDoc = cmd.build!(ctx, { ...defs, deg, op: 'join' });
    const joinOutputs = assertAllStrictValid(joinDoc, `Holed top face ${deg}° Join`);
    assert.equal(joinOutputs.length, 1);
    const joinVol = brepMassProperties(joinOutputs[0].brep, 1).volume;
    const expectedJoin = plateVol + fullRevVol * (deg / 360);
    assert.ok(
      Math.abs(joinVol - expectedJoin) / expectedJoin < 2e-3,
      `${deg}° Join expected vol ~${expectedJoin.toFixed(1)}, got ${joinVol.toFixed(1)}`,
    );
  }
});

test('#3571 (3): Circular planar cap, filleted top face, symmetric/two-sided, Cut/Intersect, and custom straight edge pick all succeed', () => {
  const cmd = commandById('revolve')!;

  // (a) Cylinder circular top face: no straight boundary edge → axis offsets strictly outside circle (no single-point pinch!)
  const cylDoc = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6 }),
    { kind: 'extrude', sketch: 0, height: 10 },
  );
  const cylBodies = bodiesOf(cylDoc);
  const cylTop = faceNamed(cylBodies[0], 'n1.top');
  const cylCtx: Ctx = { doc: cylDoc, bodies: cylBodies, selection: { faces: [{ body: 0, face: cylTop }], edges: [], bodies: [] } };
  assert.equal(cmd.available(cylCtx).ok, true);
  const cylDefs = cmd.defaults!(cylCtx);
  assert.equal(cylDefs.axis, 'y');
  assert.ok(Number(cylDefs.axisOffset) < -6, `circular cap must offset strictly outside -6, got ${cylDefs.axisOffset}`);
  assertAllStrictValid(cmd.build!(cylCtx, cylDefs), 'Cylinder circular cap default Revolve');
  assertAllStrictValid(cmd.build!(cylCtx, { ...cylDefs, deg: 360, op: 'new' }), 'Cylinder circular cap 360° torus');

  // (b) Filleted-corner plate top face (arcs tangent to straight outer edge)
  const filletedDoc = withNode(
    rectanglePart(40, 20, 8),
    { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.side1', 'n1.side2|n1.side3'], radius: 4 },
  );
  const filBodies = bodiesOf(filletedDoc);
  const filTop = filBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(filTop >= 0);
  const filCtx: Ctx = { doc: filletedDoc, bodies: filBodies, selection: { faces: [{ body: 0, face: filTop }], edges: [], bodies: [] } };
  assert.equal(cmd.available(filCtx).ok, true);
  assertAllStrictValid(cmd.build!(filCtx, cmd.defaults!(filCtx)), 'Filleted top face default Revolve');

  // (c) Symmetric, Two-sided, Cut, Intersect, and custom straight edge hinge pick on Box top face
  const boxDoc = rectanglePart(20, 12, 10);
  const boxBodies = bodiesOf(boxDoc);
  const boxTop = faceNamed(boxBodies[0], 'n1.top');
  const boxCtx: Ctx = { doc: boxDoc, bodies: boxBodies, selection: { faces: [{ body: 0, face: boxTop }], edges: [], bodies: [] } };
  const boxDefs = cmd.defaults!(boxCtx);

  assertAllStrictValid(
    cmd.build!(boxCtx, { ...boxDefs, direction: 'symmetric', deg: 60, op: 'new' }),
    'Box top face symmetric 60°',
  );
  assertAllStrictValid(
    cmd.build!(boxCtx, { ...boxDefs, direction: 'two-sided', deg: 60, deg2: 30, op: 'new' }),
    'Box top face two-sided 60°/30°',
  );
  assertAllStrictValid(
    cmd.build!(boxCtx, { ...boxDefs, direction: 'symmetric', deg: 45, op: 'cut' }),
    'Box top face symmetric Cut',
  );
  // At deg=60 (±30°), R=20 * sin(30°) === 10.0 mm pinches the z=0 bottom plane along a non-manifold knife edge
  assert.throws(
    () => partBreps(cmd.build!(boxCtx, { ...boxDefs, direction: 'symmetric', deg: 60, op: 'cut' })),
    /not a manifold solid/i,
  );
  assertAllStrictValid(
    cmd.build!(boxCtx, { ...boxDefs, direction: 'symmetric', deg: 60, op: 'intersect' }),
    'Box top face symmetric Intersect',
  );

  // Pick a custom straight top edge of the box as hinge axis
  const topEdge = boxBodies[0].mesh.edges.findIndex(e => e.names.includes('n1.side2|n1.top'));
  assert.ok(topEdge >= 0, 'expected straight top edge n1.side2|n1.top');
  const picked = cmd.onPick!(boxCtx, boxDefs, { edge: { body: 0, edge: topEdge }, face: null });
  assert.ok(picked && !('error' in picked), 'picking straight edge in face plane must succeed');
  assert.equal(picked.axis, 'edge');
  assertAllStrictValid(cmd.build!(boxCtx, { ...picked, deg: 90, op: 'join' }), 'Box top face custom straight edge hinge');

  // (d) Horizontal slot top face: semicircular left/right ends → safeFaceRevolveAxis picks straight bottom edge (axis='x', y=minY)
  const slotDoc = withNode(
    withNode(emptyDoc(), {
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [-10, -5] },
        { kind: 'arc', start: [10, -5], center: [10, 0], direction: 'ccw' },
        { kind: 'line', start: [10, 5] },
        { kind: 'arc', start: [-10, 5], center: [-10, 0], direction: 'ccw' },
      ],
    }),
    { kind: 'extrude', sketch: 0, height: 6 },
  );
  const slotBodies = bodiesOf(slotDoc);
  const slotTop = faceNamed(slotBodies[0], 'n1.top');
  const slotCtx: Ctx = { doc: slotDoc, bodies: slotBodies, selection: { faces: [{ body: 0, face: slotTop }], edges: [], bodies: [] } };
  assert.equal(cmd.available(slotCtx).ok, true);
  const slotDefs = cmd.defaults!(slotCtx);
  assert.equal(slotDefs.axis, 'x', 'horizontal slot must choose horizontal straight edge as safe hinge axis');
  assert.equal(slotDefs.axisOffset, -5);
  assertAllStrictValid(cmd.build!(slotCtx, slotDefs), 'Horizontal slot top face default Revolve');

  // (e) Custom straight edge pick on a vertical Box side face (non-XY plane fixed axis)
  const boxSide = boxBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[0] > 0.99);
  assert.ok(boxSide >= 0);
  const sideCtx: Ctx = { doc: boxDoc, bodies: boxBodies, selection: { faces: [{ body: 0, face: boxSide }], edges: [], bodies: [] } };
  const sideDefs = cmd.defaults!(sideCtx);
  const sideEdge = boxBodies[0].mesh.edges.findIndex(e => e.straight && (e.faces[0] === boxSide || e.faces[1] === boxSide));
  assert.ok(sideEdge >= 0);
  const pickedSide = cmd.onPick!(sideCtx, sideDefs, { edge: { body: 0, edge: sideEdge }, face: null });
  assert.ok(pickedSide && !('error' in pickedSide) && pickedSide.axis === 'edge');
  assertAllStrictValid(cmd.build!(sideCtx, { ...pickedSide, deg: 90, op: 'join' }), 'Box vertical side face custom edge hinge');
});

test('#3571 (4): Curved cylindrical face is cleanly refused while existing sketch-based Revolve defaults remain unchanged', () => {
  const cmd = commandById('revolve')!;

  const cylDoc = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6 }),
    { kind: 'extrude', sketch: 0, height: 10 },
  );
  const cylBodies = bodiesOf(cylDoc);
  const wallIdx = cylBodies[0].mesh.faces.findIndex(f => f.kind === 'curved');
  assert.ok(wallIdx >= 0, 'expected curved cylindrical wall face');

  const wallCtx: Ctx = { doc: cylDoc, bodies: cylBodies, selection: { faces: [{ body: 0, face: wallIdx }], edges: [], bodies: [] } };
  const avail = cmd.available(wallCtx);
  assert.equal(avail.ok, false);
  assert.equal(avail.reason, 'Pick a flat face: a curved one has no plane to revolve.');

  // Existing sketch selection preserves original defaults (axisOffset: 0, deg: 360)
  const skDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 10] });
  const skCtx: Ctx = { doc: skDoc, bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [0] } };
  assert.equal(cmd.available(skCtx).ok, true);
  const skDefs = cmd.defaults!(skCtx);
  assert.equal(skDefs.axis, 'y');
  assert.equal(skDefs.axisOffset, 0);
  assert.equal(skDefs.deg, 360);
});
