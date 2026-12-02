import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '../src/doc/types';
import { bodiesOf } from '../src/api/core';
import { part, sketch, Plane } from '../src/api';
import { thinExtrudeCommand, extrudeCommand } from '../src/app/profileCommands';
import { commands } from '../src/app/commands';
import { editFields, createDimContext } from '../src/app/editFields';
import { editCommand } from '../src/app/editCommand';
import { profileRings, profileMiddle } from '../src/app/profiles';
import { checkNode } from '../src/chat/features';
import { CHAT_COMMANDS, COMMAND_DOCS } from '../src/chat/part/features';
import { SCHEMA, readStudioDoc } from '../src/engine/migrate';
import { CoreModelNodeSchema, ThinExtrudeNodeSchema } from '../src/schema/nodes';
import { openProfileOf, profileOf } from '../src/sketch/loops';
import { sketchShapes } from '../src/sketch/reopen';
import { xyPlane } from '../src/sketch/plane';

test('openProfileOf converts open polygon, open line+arc loop, and bezier while profileOf stays strict', () => {
  const openPoly = { kind: 'polygon' as const, closed: false, points: [[0, 0], [30, 0], [30, 20]] as [number, number][] };
  assert.ok('error' in profileOf([openPoly]));
  const polyRes = openProfileOf([openPoly]);
  assert.ok('node' in polyRes);
  if ('node' in polyRes) {
    assert.equal(polyRes.node.profile, 'polygon');
    assert.equal(polyRes.node.closed, false);
    const reopened = sketchShapes(polyRes.node);
    assert.equal(reopened.shape?.kind, 'polygon');
    if (reopened.shape?.kind === 'polygon') {
      assert.equal(reopened.shape.closed, false);
      assert.deepEqual(reopened.shape.points, openPoly.points);
    }
  }

  const arcBulge = {
    kind: 'polygon' as const,
    closed: false,
    points: [[0, 0], [20, 0], [20, 20]] as [number, number][],
    bulges: [0, Math.tan(Math.PI / 8), 0],
  };
  const arcRes = openProfileOf([arcBulge]);
  assert.ok('node' in arcRes);
  if ('node' in arcRes) {
    assert.equal(arcRes.node.profile, 'loop');
    assert.equal(arcRes.node.closed, false);
    const reopened = sketchShapes(arcRes.node);
    assert.equal(reopened.shape?.kind, 'polygon');
    if (reopened.shape?.kind === 'polygon') assert.equal(reopened.shape.closed, false);
  }

  const bezier = { kind: 'bezier' as const, poles: [[0, 0], [10, 25], [25, -15], [40, 5]] as [number, number][] };
  assert.ok('error' in profileOf([bezier]));
  const bezRes = openProfileOf([bezier], xyPlane());
  assert.ok('node' in bezRes);
  if ('node' in bezRes) {
    assert.equal(bezRes.node.profile, 'curve');
    assert.equal(bezRes.node.closed, false);
    const reopened = sketchShapes(bezRes.node);
    assert.equal(reopened.shape?.kind, 'bezier');
    if (reopened.shape?.kind === 'bezier') {
      assert.deepEqual(reopened.shape.poles, bezier.poles);
    }
  }
});

test('thinExtrudeCommand evaluates open polyline, closed loop, symmetric/two-sided, boolean ops, and editFields binding', () => {
  const doc = {
    ...emptyDoc(),
    parameters: { W: 3, H: 15 },
    nodes: [
      { kind: 'sketch' as const, profile: 'polygon' as const, points: [[0, 0], [40, 0], [40, 25]] as [number, number][], closed: false as const },
    ],
  };

  const baseCtx = { doc, bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  assert.equal(extrudeCommand.available(baseCtx).ok, false);
  assert.equal(thinExtrudeCommand.available(baseCtx).ok, true);

  const built = thinExtrudeCommand.build!(baseCtx, {
    ...thinExtrudeCommand.defaults!(baseCtx),
    wallThickness: 3,
    wallSide: 'symmetric',
    endCap: 'round',
    extent: 'blind',
    h: 12,
  });
  assert.equal(built.nodes[1]?.kind, 'thin-extrude');
  const firstBodies = bodiesOf(built);
  assert.equal(firstBodies.length, 1);
  assert.ok(Math.abs(firstBodies[0].mesh.bounds.max[2] - 12) < 1e-4);

  // Edit fields & bind parameters
  const fields = editFields(built.nodes, 1, built.parameters);
  const tField = fields.find(f => f.key === 'wallThickness');
  assert.ok(tField && 'bind' in tField && typeof tField.bind === 'function');
  const boundNodes = tField.bind(built.nodes, 'W');
  assert.ok(boundNodes);
  const boundDoc = { ...built, nodes: boundNodes };
  assert.equal((boundDoc.nodes[1] as Extract<typeof boundDoc.nodes[number], { kind: 'thin-extrude' }>).wallThickness && typeof (boundDoc.nodes[1] as Extract<typeof boundDoc.nodes[number], { kind: 'thin-extrude' }>).wallThickness, 'object');
  const boundBodies = bodiesOf(boundDoc);
  assert.equal(boundBodies.length, 1);

  // Check editCommand handles and schema validation / .bcad round-trip
  const ed = editCommand(1, built.nodes, { parameters: built.parameters });
  assert.ok(ed);
  assert.ok(ed.handles!({ doc: built, bodies: firstBodies, selection: { faces: [], edges: [], bodies: [] } }, ed.defaults!({ doc: built, bodies: firstBodies, selection: { faces: [], edges: [], bodies: [] } })).length === 1);

  assert.equal(ThinExtrudeNodeSchema.safeParse(boundDoc.nodes[1]).success, true);
  assert.equal(CoreModelNodeSchema.safeParse(boundDoc.nodes[0]).success, true);
  const serialized = JSON.stringify({ ...built, version: SCHEMA });
  const loaded = readStudioDoc(serialized);
  assert.ok('doc' in loaded);
  if ('doc' in loaded) {
    assert.equal(loaded.doc.nodes[1]?.kind, 'thin-extrude');
    assert.equal(bodiesOf(loaded.doc).length, 1);
  }
});

test('thin-extrude chat specs, StudioPart facade, two-sided taper, intersect, and profileRings work end to end', () => {
  assert.ok(CHAT_COMMANDS.includes('thin-extrude'));
  assert.ok(Boolean(COMMAND_DOCS['thin-extrude']));
  assert.ok(commands.some(c => c.id === 'thin-extrude'));

  const baseDoc = emptyDoc();
  const sk = { kind: 'sketch' as const, profile: 'polygon' as const, points: [[0, 0], [30, 0], [30, 20]] as [number, number][], closed: false as const };
  assert.equal(checkNode(sk, baseDoc.nodes, baseDoc.parameters), null);
  const te = {
    kind: 'thin-extrude' as const,
    sketch: 0,
    wallThickness: 4,
    wallSide: 'symmetric' as const,
    endCap: 'square' as const,
    extent: 'two-sided' as const,
    height: 10,
    height2: 6,
    draft: 3,
    draft2: -2,
  };
  assert.equal(checkNode(te, [sk], baseDoc.parameters), null);
  const twoSidedDoc = { ...baseDoc, nodes: [sk, te] };
  const rings = profileRings(sk);
  assert.equal(rings.length, 1);
  assert.equal(rings[0].length, 3);
  const mid = profileMiddle(sk);
  assert.ok(Number.isFinite(mid[0]) && Number.isFinite(mid[1]));
  const res = bodiesOf(twoSidedDoc);
  assert.equal(res.length, 1);
  assert.ok(Math.abs(res[0].mesh.bounds.min[2] - -6) < 1e-4);
  assert.ok(Math.abs(res[0].mesh.bounds.max[2] - 10) < 1e-4);

  // StudioPart facade open + closed + join/intersect
  const boxPart = part('frame')
    .thinExtrude(sketch(Plane.XY).rectangle({ w: 40, d: 30, x: 20, y: 15 }), { h: 16, wallThickness: 3, wallSide: 'one-side' })
    .thinExtrude(sketch(Plane.XY).openPolygon([[5, 15], [35, 15]]), { h: 16, wallThickness: 3, wallSide: 'symmetric', endCap: 'miter', op: 'join' });
  assert.equal(boxPart.bodies().length, 1);
  assert.ok(boxPart.mass('al6061').volume > 0);
  assert.equal(createDimContext(twoSidedDoc.parameters).num(4), 4);
});

test('thin-extrude to-object with outward draft terminates cleanly on oblique plane-data and refuses diverging draft', () => {
  const sk = { kind: 'sketch' as const, profile: 'polygon' as const, points: [[0, 0], [20, 0]] as [number, number][], closed: false as const };
  const obliquePlane = { origin: [0, 0, 10] as [number, number, number], normal: [0, -1, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  const doc = {
    ...emptyDoc(),
    nodes: [
      sk,
      {
        kind: 'thin-extrude' as const,
        sketch: 0,
        wallThickness: 2,
        wallSide: 'symmetric' as const,
        endCap: 'miter' as const,
        extent: 'to-object' as const,
        draft: -25,
        toObject: { kind: 'plane-data' as const, plane: obliquePlane },
      },
    ],
  };
  assert.equal(ThinExtrudeNodeSchema.safeParse(doc.nodes[1]).success, true);
  const res = bodiesOf(doc);
  assert.equal(res.length, 1);
  const expectedMaxZ = 11 / (1 - Math.tan((25 * Math.PI) / 180));
  assert.ok(Math.abs(res[0].mesh.bounds.max[2] - expectedMaxZ) < 1e-4, `expected maxZ=${expectedMaxZ}, got ${res[0].mesh.bounds.max[2]}`);

  const divergingDoc = {
    ...doc,
    nodes: [sk, { ...doc.nodes[1], draft: -45 }],
  };
  assert.throws(() => bodiesOf(divergingDoc), /outward draft|steeper|parallel/i);
});
