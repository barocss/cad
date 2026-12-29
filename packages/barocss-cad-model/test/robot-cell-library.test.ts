import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc } from '../src/doc/types';
import { rectanglePart } from '../src/doc/graph';
import { evaluateDoc } from '../src/engine/evaluate';
import { addPart } from '../src/assembly/edit';
import {
  ROBOT_CELL_CATEGORY,
  ROBOT_CELL_CATALOG,
  ROBOT_CELL_COMPONENT_KINDS,
  ROBOT_CELL_ERROR_CODES,
  RobotCellError,
  auditRobotCellPlacement,
  buildSampleRobotCellAssembly,
  createConveyorComponent,
  createLinearRailComponent,
  createRobotCellComponent,
  createSafetyFenceComponent,
  createTurntableComponent,
  createWorkTableComponent,
  getRobotCellCatalogEntry,
  listRobotCellCatalog,
  placeRobotCellComponent,
  verifyRobotCellEndToEnd,
} from '../src/robot/cellLibrary';
import { poseOf, robotViewOf, treeOf } from '../src/robot/verbs';
import { jointValuesIn } from '../src/robot/units';

test('catalog exposes all 5 robot-cell components with Studio-consumable metadata and parameter descriptors', () => {
  const catalog = listRobotCellCatalog();
  assert.equal(catalog.length, 5);
  assert.deepEqual(
    catalog.map(e => e.kind),
    [...ROBOT_CELL_COMPONENT_KINDS],
  );
  for (const kind of ROBOT_CELL_COMPONENT_KINDS) {
    const entry = getRobotCellCatalogEntry(kind);
    assert.equal(entry.category, ROBOT_CELL_CATEGORY);
    assert.equal(entry.bomRole, 'cell_equipment');
    assert.ok(entry.id.startsWith('robot-cell/'));
    assert.ok(entry.parameters.length >= 5);
    assert.ok(entry.referenceFrameNames.includes('origin'));
  }
  assert.equal(ROBOT_CELL_CATALOG.length, 5);
});

test('all 5 parametric cell generators produce watertight solid B-Rep geometry, exact bounds, and reference frames', () => {
  const artifacts = [
    createConveyorComponent({ length: 1000, width: 350, height: 700, beltDirection: '+y', railHeight: 25 }),
    createSafetyFenceComponent({ panelWidth: 900, panelCount: 3, height: 1900, doorWidth: 750, doorPosition: 1350 }),
    createWorkTableComponent({ length: 1100, width: 650, height: 820, topThickness: 35, legSection: 45 }),
    createTurntableComponent({ diameter: 500, height: 220, rotationAxis: 'z', minAngleDeg: -90, maxAngleDeg: 180 }),
    createLinearRailComponent({ strokeLength: 1600, width: 220, height: 150, carriageLength: 300, carriagePosition: 450 }),
  ];

  for (const art of artifacts) {
    assert.equal(art.category, 'robot-cell');
    assert.ok(art.bomMetadata.partNumber.startsWith('RC-'));
    const ev = evaluateDoc(art.doc, 0, 6, false);
    assert.equal(ev.ok, true, `${art.kind} failed B-Rep evaluation`);
    if (!ev.ok) continue;
    assert.ok(ev.bodies.length >= 2, `${art.kind} expected multi-body solid geometry`);
    const totalVol = ev.bodies.reduce((sum, b) => sum + (b.volume ?? 0), 0);
    assert.ok(totalVol > 1e5, `${art.kind} expected substantial positive solid volume, got ${totalVol}`);
    // Verify floor contact at Z=0
    const minZ = Math.min(...ev.bodies.map(b => b.mesh.bounds.min[2]));
    const maxZ = Math.max(...ev.bodies.map(b => b.mesh.bounds.max[2]));
    assert.ok(Math.abs(minZ) < 1e-3, `${art.kind} minZ should sit on floor Z=0, got ${minZ}`);
    assert.ok(Math.abs(maxZ - art.boundsMm.max[2]) < 1e-2, `${art.kind} maxZ ${maxZ} vs declared ${art.boundsMm.max[2]}`);
  }

  // Verify beltDirection '+y' rotates conveyor frames properly
  const conv = artifacts[0];
  assert.deepEqual(conv.entryDirection, [0, 1, 0]);
  const pick = conv.frames.find(f => f.name === 'pick');
  assert.deepEqual(pick?.origin, [0, 0, 700]);
  const entry = conv.frames.find(f => f.name === 'entry');
  assert.deepEqual(entry?.origin, [0, -500, 700]);

  // Verify linear_rail carriage frame tracks carriagePosition
  const rail = artifacts[4];
  const carriage = rail.frames.find(f => f.name === 'carriage');
  // -1600/2 + 450 + 300/2 = -800 + 600 = -200
  assert.deepEqual(carriage?.origin, [-200, 0, 150]);

  // Unified factory matches individual generator
  const viaFactory = createRobotCellComponent('work_table', { length: 800, width: 500, height: 750 });
  assert.equal(viaFactory.kind, 'work_table');
  assert.deepEqual(viaFactory.boundsMm.max, [400, 250, 750]);
});

test('placeRobotCellComponent transforms frames to world space and auditRobotCellPlacement detects floating, origin-abandoned, and floor violations', () => {
  let doc = rectanglePart(150, 150, 400);
  const conveyor = createConveyorComponent({ length: 800, width: 300, height: 600, beltDirection: '+x' });
  const placed = placeRobotCellComponent(doc, conveyor, {
    position: [500, 100, 0],
    rotation: [0, 0, 90],
    grounded: true,
  });
  doc = placed.doc;

  // Rotating +x entryDirection by +90 deg around Z yields +y ([0, 1, 0])
  const worldEntry = placed.worldFrames.find(f => f.name === 'entry')!;
  assert.deepEqual(worldEntry.direction, [0, 1, 0]);
  assert.deepEqual(worldEntry.origin, [500, -300, 600]);

  // Cleanly grounded & positioned cell passes placement audit
  const cleanAudit = auditRobotCellPlacement(doc);
  assert.equal(cleanAudit.ok, true, JSON.stringify(cleanAudit.findings));
  assert.equal(cleanAudit.status, 'pass');
  assert.equal(cleanAudit.summary.groundedCount, 1);

  // Add floating ungrounded work table -> UNGROUNDED_FLOATING
  const table = createWorkTableComponent({ length: 600, width: 400, height: 600 });
  const floatingDoc = addPart(doc, { name: 'FloatingTable', doc: table.doc, position: [-500, 0, 0], grounded: false }).doc;
  const floatAudit = auditRobotCellPlacement(floatingDoc);
  assert.equal(floatAudit.ok, false);
  assert.ok(floatAudit.findings.some(f => f.code === 'UNGROUNDED_FLOATING'));

  // Add component left unplaced at origin [0, 0, 0] -> ORIGIN_ABANDONED
  const originDoc = addPart(doc, { name: 'AbandonedTable', doc: table.doc, position: [0, 0, 0], grounded: true }).doc;
  const originAudit = auditRobotCellPlacement(originDoc);
  assert.equal(originAudit.ok, false);
  assert.ok(originAudit.findings.some(f => f.code === 'ORIGIN_ABANDONED'));

  // Add component floating 80 mm above floor -> FLOOR_GAP
  const gapDoc = placeRobotCellComponent(doc, table, { position: [-600, 0, 80], grounded: true }).doc;
  const gapAudit = auditRobotCellPlacement(gapDoc);
  assert.equal(gapAudit.ok, false);
  assert.ok(gapAudit.findings.some(f => f.code === 'FLOOR_GAP'));

  // Add component sinking 30 mm below floor -> FLOOR_PENETRATION
  const sinkDoc = placeRobotCellComponent(doc, table, { position: [-600, 0, -30], grounded: true }).doc;
  const sinkAudit = auditRobotCellPlacement(sinkDoc);
  assert.equal(sinkAudit.ok, false);
  assert.ok(sinkAudit.findings.some(f => f.code === 'FLOOR_PENETRATION'));
});

test('E2E #4933 sample cell (robot + conveyor + work_table + safety_fence) passes placement audit, interference check, full-cell BOM, and motion reach to conveyor pick point', async () => {
  const cell = await buildSampleRobotCellAssembly();
  const report = await verifyRobotCellEndToEnd(cell);

  assert.equal(report.placementAudit.ok, true, JSON.stringify(report.placementAudit.findings));
  assert.equal(report.interference.ok, true, JSON.stringify(report.interference.interferences));
  assert.ok(report.interference.checkedPairs >= 10, `expected >= 10 checked part pairs, got ${report.interference.checkedPairs}`);
  assert.equal(report.bom.ok, true);
  assert.ok(report.bom.lineCount >= 5, `expected >= 5 BOM lines across robot + cell equipment, got ${report.bom.lineCount}`);
  assert.ok(report.bom.totalMassG > 1000, `expected positive full-cell mass, got ${report.bom.totalMassG}`);
  assert.ok(report.bom.items.includes('InfeedConveyor'));
  assert.ok(report.bom.items.includes('AssemblyWorkTable'));
  assert.ok(report.bom.items.includes('FrontSafetyFence'));

  assert.equal(report.motionReach.ok, true, JSON.stringify(report.motionReach));
  assert.equal(report.motionReach.motionClear, true);
  assert.ok(report.motionReach.minPickXyDistanceMm <= 0.1, `expected TCP exact reach to conveyor pick XY, got ${report.motionReach.minPickXyDistanceMm} mm`);
  assert.ok(
    Math.abs(report.motionReach.pickHoverClearanceZMm - 60) <= 0.5,
    `expected exact 60 mm hover clearance above conveyor deck (Z=610 vs 550), got ${report.motionReach.pickHoverClearanceZMm}`,
  );
  assert.equal(report.ok, true);

  // Also confirm TCP reaches the work table place frame at waypoint [90°, 0°]
  const baseEv = evaluateDoc(cell.doc, 0, 6, false);
  assert.equal(baseEv.ok, true);
  if (baseEv.ok) {
    const view = await robotViewOf(cell.doc, baseEv.bodies, async d => evaluateDoc(d, 0, 6, false));
    const tree = treeOf(view);
    const [j1, j2] = cell.jointKeys;
    const atTable = poseOf(view, jointValuesIn(tree, { [j1]: 90, [j2]: 0 }), tree, false).reply;
    const tcp = atTable.frames?.find(f => f.frame === cell.tcpFrameName);
    assert.ok(tcp, 'expected tcp frame at table place pose');
    const xyErr = Math.hypot(
      tcp.position[0] - cell.tablePlaceWorldPoint[0],
      tcp.position[1] - cell.tablePlaceWorldPoint[1],
    );
    assert.ok(xyErr <= 0.1, `expected TCP to reach table place point, XY err=${xyErr}`);
  }

  // Negative interference check: move conveyor into the robot base pedestal -> real B-Rep overlap detected!
  const collidedCell = {
    ...cell,
    doc: {
      ...cell.doc,
      instances: (cell.doc.instances ?? []).map(inst =>
        inst.id === cell.conveyorId ? { ...inst, position: [50, 0, 0] as [number, number, number] } : inst,
      ),
    },
  };
  const collidedReport = await verifyRobotCellEndToEnd(collidedCell);
  assert.equal(collidedReport.interference.ok, false, 'overlapping conveyor and robot base must fail interference check');
  assert.ok(collidedReport.interference.interferences.length >= 1);
  assert.ok(collidedReport.interference.interferences[0].overlapVolumeMm3 > 1000);
});

test('fail-closed input guards reject NaN, Infinity, non-positive dims, out-of-range params, and prototype keys', () => {
  const expectErr = (fn: () => unknown, code: string) => {
    assert.throws(fn, (err: unknown) => err instanceof RobotCellError && err.code === code);
  };

  expectErr(() => createRobotCellComponent('unknown_equip' as never), ROBOT_CELL_ERROR_CODES.INVALID_COMPONENT_KIND);
  expectErr(() => createConveyorComponent({ length: Number.NaN }), ROBOT_CELL_ERROR_CODES.INVALID_DIMENSION);
  expectErr(() => createConveyorComponent({ width: Number.POSITIVE_INFINITY }), ROBOT_CELL_ERROR_CODES.INVALID_DIMENSION);
  expectErr(() => createConveyorComponent({ height: -10 }), ROBOT_CELL_ERROR_CODES.INVALID_PARAMETER_RANGE);
  expectErr(() => createConveyorComponent({ beltDirection: '+z' as never }), ROBOT_CELL_ERROR_CODES.INVALID_DIRECTION);
  expectErr(() => createSafetyFenceComponent({ panelCount: 2.5 }), ROBOT_CELL_ERROR_CODES.INVALID_DIMENSION);
  expectErr(() => createSafetyFenceComponent({ panelWidth: 500, panelCount: 1, doorWidth: 490 }), ROBOT_CELL_ERROR_CODES.INVALID_PARAMETER_RANGE);
  expectErr(() => createWorkTableComponent({ height: 300, topThickness: 280 }), ROBOT_CELL_ERROR_CODES.INVALID_PARAMETER_RANGE);
  expectErr(() => createTurntableComponent({ minAngleDeg: 90, maxAngleDeg: 90 }), ROBOT_CELL_ERROR_CODES.INVALID_PARAMETER_RANGE);
  expectErr(() => createTurntableComponent({ rotationAxis: 'w' as never }), ROBOT_CELL_ERROR_CODES.INVALID_DIRECTION);
  expectErr(() => createLinearRailComponent({ strokeLength: 1000, carriageLength: 300, carriagePosition: 750 }), ROBOT_CELL_ERROR_CODES.INVALID_PARAMETER_RANGE);
  expectErr(() => createLinearRailComponent({ strokeLength: 1000, carriageLength: 300, carriagePosition: -1 }), ROBOT_CELL_ERROR_CODES.INVALID_PARAMETER_RANGE);

  // Prototype-pollution keys
  const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
  expectErr(() => createConveyorComponent(protoPayload as never), ROBOT_CELL_ERROR_CODES.INVALID_KEY);
  expectErr(() => createWorkTableComponent({ name: 'constructor' }), ROBOT_CELL_ERROR_CODES.INVALID_KEY);

  // Bad placement
  const tbl = createWorkTableComponent();
  expectErr(
    () => placeRobotCellComponent(emptyDoc(), tbl, { position: [Number.NaN, 0, 0] }),
    ROBOT_CELL_ERROR_CODES.INVALID_PLACEMENT,
  );
  expectErr(
    () => placeRobotCellComponent(emptyDoc(), tbl, null as never),
    ROBOT_CELL_ERROR_CODES.INVALID_PLACEMENT,
  );
  expectErr(
    () => placeRobotCellComponent(emptyDoc(), tbl, JSON.parse('{"position":[100,0,0],"__proto__":{"polluted":true}}') as never),
    ROBOT_CELL_ERROR_CODES.INVALID_KEY,
  );
  expectErr(
    () => placeRobotCellComponent(emptyDoc(), tbl, {
      position: [100, 0, 0],
      mate: JSON.parse('{"kind":"coincident","a":{"part":"base","face":"n1.top"},"bFace":"n1.bottom","__proto__":{"x":1}}') as never,
    }),
    ROBOT_CELL_ERROR_CODES.INVALID_KEY,
  );

  // R2 fail-closed auditRobotCellPlacement guards
  expectErr(() => auditRobotCellPlacement(null as never), ROBOT_CELL_ERROR_CODES.INVALID_PLACEMENT);
  expectErr(() => auditRobotCellPlacement(emptyDoc(), null as never), ROBOT_CELL_ERROR_CODES.INVALID_DIMENSION);
  expectErr(
    () => auditRobotCellPlacement(emptyDoc(), JSON.parse('{"__proto__":{"polluted":true}}') as never),
    ROBOT_CELL_ERROR_CODES.INVALID_KEY,
  );
  expectErr(
    () => auditRobotCellPlacement(emptyDoc(), { constructor: 'bad' } as never),
    ROBOT_CELL_ERROR_CODES.INVALID_KEY,
  );
});

test('R2 verifyRobotCellEndToEnd rejects null inputs, prototype keys, and invalid motionSamples with RobotCellError', async () => {
  const expectReject = async (fn: () => Promise<unknown>, code: string) => {
    await assert.rejects(fn, (err: unknown) => err instanceof RobotCellError && err.code === code);
  };

  await expectReject(() => verifyRobotCellEndToEnd(null as never), ROBOT_CELL_ERROR_CODES.INVALID_PLACEMENT);

  const cell = await buildSampleRobotCellAssembly();
  await expectReject(() => verifyRobotCellEndToEnd(cell, null as never), ROBOT_CELL_ERROR_CODES.INVALID_DIMENSION);
  await expectReject(
    () => verifyRobotCellEndToEnd(cell, JSON.parse('{"__proto__":{"polluted":true}}') as never),
    ROBOT_CELL_ERROR_CODES.INVALID_KEY,
  );

  for (const badSamples of [0, -5, 1, 1001]) {
    await expectReject(
      () => verifyRobotCellEndToEnd(cell, { motionSamples: badSamples }),
      ROBOT_CELL_ERROR_CODES.INVALID_PARAMETER_RANGE,
    );
  }
  for (const nonIntSamples of [Number.NaN, 2.5, Number.POSITIVE_INFINITY]) {
    await expectReject(
      () => verifyRobotCellEndToEnd(cell, { motionSamples: nonIntSamples }),
      ROBOT_CELL_ERROR_CODES.INVALID_DIMENSION,
    );
  }
});
