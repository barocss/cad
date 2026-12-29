import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MODULE_INTERFACE_SPEC_SCHEMA,
  ModuleInterfaceSpecError,
  assessPinnedSpecImpact,
  checkDocModuleInterfaceCompatibility,
  checkModuleInterfaceCompatibility,
  computeModuleInterfaceSpecDigest,
  diffModuleInterfaceSpecs,
  exportModuleInterfaceSpec,
  parseModuleInterfaceSpec,
  pinModuleInterfaceSpec,
  readPinnedModuleInterfaceSpecs,
  serializeModuleInterfaceSpec,
  validateDocInterfaces,
  validateInterfacesContract,
  validateModuleInterfaceSpec,
  verifyModuleInterfaceSpec,
  type ModuleInterfaceSpec,
} from '../src/api';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { dispatchTool } from '../src/chat/tools';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

/** Builds a rectangular plate `[x0..x0+w] x [y0..y0+d] x [z0..z0+h]` with optional vertical cylindrical through-holes. */
async function buildPlateDoc(opts: {
  w: number;
  d: number;
  h: number;
  x?: number;
  y?: number;
  z?: number;
  holes?: readonly { x: number; y: number; d: number }[];
}): Promise<StudioDoc> {
  let state = { doc: emptyDoc(), bodies: [] as never[] };
  const boxRes = await dispatchTool(
    state,
    'run_command',
    { command: 'box', values: { w: opts.w, d: opts.d, h: opts.h, x: opts.x ?? 0, y: opts.y ?? 0, z: opts.z ?? 0 } },
    evaluate,
  );
  assert.equal(boxRes.isError, false, boxRes.content);
  state = boxRes.state;
  for (const h of opts.holes ?? []) {
    const holeRes = await dispatchTool(
      state,
      'run_command',
      { command: 'hole', faces: ['n1.top'], values: { d: h.d, x: h.x, y: h.y } },
      evaluate,
    );
    assert.equal(holeRes.isError, false, holeRes.content);
    state = holeRes.state;
  }
  return state.doc;
}

/** Builds a Doc A assembly containing a carrier `p1` and a swappable sensor module `p2` with full contracts. */
async function buildHostDocA(): Promise<StudioDoc> {
  const holes = [
    { x: 10, y: 10, d: 4 },
    { x: 50, y: 10, d: 4 },
    { x: 50, y: 30, d: 4 },
    { x: 10, y: 30, d: 4 },
  ];
  const p1Doc = await buildPlateDoc({ w: 60, d: 40, h: 10, holes });
  const p2Doc = await buildPlateDoc({ w: 60, d: 40, h: 4, holes });

  return {
    ...emptyDoc(),
    instances: [
      { id: 'p1', name: 'carrier', doc: p1Doc, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'p2', name: 'sensor-module', doc: p2Doc, position: [0, 0, 10], rotation: [0, 0, 0] },
    ],
    references: {
      version: 1,
      references: [],
      datums: [
        {
          id: 'D_MATE',
          name: 'Module Seating Plane',
          kind: 'plane',
          origin: [30, 20, 10],
          normal: [0, 0, -1],
          xAxis: [1, 0, 0],
        },
      ],
      keepouts: [
        {
          id: 'K_ANTENNA',
          name: 'RF Keepout Box',
          frame: { origin: [20, 12, 16], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          shape: { kind: 'box', size: [20, 16, 8] },
          clearance: 1.5,
        },
        {
          id: 'K_LENS',
          name: 'Optical Keepout Cylinder',
          frame: { origin: [30, 20, 17], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          shape: { kind: 'cylinder', radius: 5, height: 10 },
          clearance: 1.0,
        },
      ],
    },
    interfaces: {
      version: 1,
      datums: ['D_MATE'],
      keepouts: ['K_ANTENNA', 'K_LENS'],
      holePatterns: [
        {
          id: 'M4_MOUNT',
          diameter: 4,
          axis: [0, 0, 1],
          positions: [
            [10, 10, 10],
            [50, 10, 10],
            [50, 30, 10],
            [10, 30, 10],
          ],
          parts: ['p1', 'p2'],
        },
      ],
      envelopes: [
        { id: 'ENV_P1', part: 'p1', min: [0, 0, 0], max: [60, 40, 10] },
        { id: 'ENV_P2', part: 'p2', min: [0, 0, 10], max: [60, 40, 15] },
      ],
      budgets: {
        mass: 120,
        parts: { p1: 80, p2: 35 },
      },
    },
  };
}

test('end-to-end: export spec from Doc A, serialize/parse with SHA-256 verification, pin in Doc B across JSON reload, and pass compatible replacement part', async () => {
  const docA = await buildHostDocA();
  const exported = exportModuleInterfaceSpec({
    doc: docA,
    targetPart: 'p2',
    moduleId: 'sensor-bay-v1',
    name: 'Sensor Bay Interface',
    specVersion: '1.0.0',
    exportedAt: '2026-12-29T00:00:00.000Z',
    connectors: [
      {
        id: 'J1_USBC',
        name: 'Power/Data USB-C',
        connectorType: 'usb-c',
        position: [60, 20, 12],
        direction: [1, 0, 0],
        up: [0, 0, 1],
        positionToleranceMm: 0.25,
        angleToleranceDeg: 2.0,
        clearanceZone: { kind: 'box', size: [10, 6, 12] },
      },
    ],
  });

  assert.equal(exported.schema, MODULE_INTERFACE_SPEC_SCHEMA);
  assert.equal(exported.mountingPatterns.length, 1);
  assert.equal(exported.envelopes.length, 1);
  assert.equal(exported.envelopes[0].id, 'ENV_P2');
  assert.equal(exported.keepouts.length, 2);
  assert.equal(exported.matingFaces.length, 1);
  assert.equal(exported.matingFaces[0].id, 'D_MATE');
  assert.equal(exported.connectors.length, 1);
  assert.equal(exported.budgets?.maxMassG, 35);
  assert.match(exported.digest, /^[a-f0-9]{64}$/);
  assert.equal(verifyModuleInterfaceSpec(exported).valid, true);

  // Serialize to standalone JSON file and parse back independently
  const json = serializeModuleInterfaceSpec(exported);
  const loaded = parseModuleInterfaceSpec(json);
  assert.deepEqual(loaded, exported);

  // Replacement part designed in a completely separate Doc B (z=10..14, matching 4 holes)
  const replacementRaw = await buildPlateDoc({
    w: 60,
    d: 40,
    h: 4,
    z: 10,
    holes: [
      { x: 10, y: 10, d: 4 },
      { x: 50, y: 10, d: 4 },
      { x: 50, y: 30, d: 4 },
      { x: 10, y: 30, d: 4 },
    ],
  });

  // Pin spec into Doc B and verify persistence across JSON serialize/deserialize reload
  const docBPinned = pinModuleInterfaceSpec(replacementRaw, loaded, {
    pinnedAt: '2026-12-29T01:00:00.000Z',
  });
  const docBReloaded = JSON.parse(JSON.stringify(docBPinned)) as StudioDoc;
  const pins = readPinnedModuleInterfaceSpecs(docBReloaded);
  assert.equal(pins.length, 1);
  assert.equal(pins[0].id, 'sensor-bay-v1');
  assert.equal(verifyModuleInterfaceSpec(pins[0].spec).valid, true);

  // Check replacement part in Doc B against pinned spec
  const report = await checkDocModuleInterfaceCompatibility(pins[0].spec, docBReloaded, evaluate, {
    connectors: [
      {
        id: 'J1_USBC',
        connectorType: 'usb-c',
        position: [60, 20, 12],
        direction: [1, 0, 0],
        up: [0, 0, 1],
      },
    ],
  });

  assert.equal(report.compatible, true, JSON.stringify(report.violations, null, 2));
  assert.equal(report.violations.length, 0);
  assert.equal(report.mountingHoles.length, 4);
  assert.ok(report.mountingHoles.every(h => h.status === 'pass' && (h.positionErrorMm ?? 99) < 1e-4));
  assert.equal(report.connectors[0].status, 'pass');
  assert.equal(report.connectors[0].clearanceViolated, false);
  assert.equal(report.envelopes[0].status, 'pass');
  assert.equal(report.keepouts.length, 2);
  assert.ok(report.keepouts.every(k => k.status === 'pass'));
  assert.equal(report.matingFaces[0].status, 'pass');
  assert.ok((report.matingFaces[0].offsetErrorMm ?? 99) < 1e-4);
  assert.ok((report.matingFaces[0].angleErrorDeg ?? 99) < 1e-4);
  assert.equal(report.budget?.status, 'pass');
});

test('planted mounting hole violations report exact position/diameter/axis deviations and reject solid bosses masquerading as bores', async () => {
  const spec = exportModuleInterfaceSpec({
    moduleId: 'plate-holes',
    name: 'Mounting Holes',
    mountingPatterns: [
      {
        id: 'P4',
        diameterMm: 4,
        axis: [0, 0, 1],
        positions: [
          [10, 10, 0],
          [50, 10, 0],
        ],
        positionToleranceMm: 0.15,
        diameterToleranceMm: 0.1,
        axisToleranceDeg: 1.0,
      },
    ],
  });

  // 1. Shift hole #1 by +0.6 mm in X and enlarge hole #0 diameter to 5.2 mm (+1.2 mm)
  const badPlate = await buildPlateDoc({
    w: 60,
    d: 30,
    h: 5,
    holes: [
      { x: 10, y: 10, d: 5.2 },
      { x: 50.6, y: 10, d: 4.0 },
    ],
  });
  const badRes = await checkDocModuleInterfaceCompatibility(spec, badPlate, evaluate);
  assert.equal(badRes.compatible, false);
  assert.equal(badRes.mountingHoles[0].status, 'fail');
  assert.ok(badRes.mountingHoles[0].violationCodes.includes('HOLE_DIAMETER_MISMATCH'));
  assert.ok(Math.abs((badRes.mountingHoles[0].diameterErrorMm ?? 0) - 1.2) < 1e-3);
  assert.equal(badRes.mountingHoles[1].status, 'fail');
  assert.ok(badRes.mountingHoles[1].violationCodes.includes('HOLE_POSITION_OFFSET'));
  assert.ok(Math.abs((badRes.mountingHoles[1].positionErrorMm ?? 0) - 0.6) < 1e-3);

  // 2. Missing hole #1 (only hole #0 drilled)
  const missingPlate = await buildPlateDoc({
    w: 60,
    d: 30,
    h: 5,
    holes: [{ x: 10, y: 10, d: 4.0 }],
  });
  const missingRes = await checkDocModuleInterfaceCompatibility(spec, missingPlate, evaluate);
  assert.equal(missingRes.compatible, false);
  assert.equal(missingRes.mountingHoles[0].status, 'pass');
  assert.equal(missingRes.mountingHoles[1].status, 'fail');
  assert.ok(missingRes.mountingHoles[1].violationCodes.includes('HOLE_MISSING'));

  // 3. Tilted hole axis (5 deg off Z)
  const rad5 = (5 * Math.PI) / 180;
  const tiltedRes = checkModuleInterfaceCompatibility(spec, {
    holes: [
      { position: [10, 10, 0], diameterMm: 4, axis: [Math.sin(rad5), 0, Math.cos(rad5)] },
      { position: [50, 10, 0], diameterMm: 4, axis: [0, 0, 1] },
    ],
  });
  assert.equal(tiltedRes.compatible, false);
  assert.ok(tiltedRes.mountingHoles[0].violationCodes.includes('HOLE_AXIS_MISALIGNED'));
  assert.ok(Math.abs((tiltedRes.mountingHoles[0].axisErrorDeg ?? 0) - 5) < 1e-3);

  // 4. Solid Ø4 cylinder boss (outward normal, NOT an inward bore) must NOT satisfy mounting hole!
  let bossDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [10, 10], radius: 2 });
  bossDoc = withNode(bossDoc, { kind: 'extrude', sketch: 0, height: 10 });
  const bossRes = await checkDocModuleInterfaceCompatibility(spec, bossDoc, evaluate);
  assert.equal(bossRes.compatible, false);
  assert.ok(bossRes.mountingHoles[0].violationCodes.includes('HOLE_MISSING'));
});

test('planted connector violations: offset, 180 deg signed reversal, wrong type, and blocked plug access zone', async () => {
  const spec = exportModuleInterfaceSpec({
    moduleId: 'conn-mod',
    name: 'Connector Module',
    connectors: [
      {
        id: 'J1',
        connectorType: 'usb-c',
        position: [30, 0, 5],
        direction: [0, -1, 0],
        up: [0, 0, 1],
        positionToleranceMm: 0.2,
        angleToleranceDeg: 2.0,
        clearanceZone: { kind: 'box', size: [10, 6, 12] },
      },
    ],
  });

  // 180 deg reversed direction (signed normal check — must report ~180 deg, never 0!) + 1.5 mm position offset + wrong type
  const rev = checkModuleInterfaceCompatibility(spec, {
    connectors: [
      {
        id: 'J1',
        connectorType: 'jst-xh-4',
        position: [31.5, 0, 5],
        direction: [0, 1, 0],
        up: [0, 0, 1],
      },
    ],
  });
  assert.equal(rev.compatible, false);
  assert.ok(rev.connectors[0].violationCodes.includes('CONNECTOR_TYPE_MISMATCH'));
  assert.ok(rev.connectors[0].violationCodes.includes('CONNECTOR_POSITION_OFFSET'));
  assert.ok(rev.connectors[0].violationCodes.includes('CONNECTOR_DIRECTION_MISALIGNED'));
  assert.ok(Math.abs((rev.connectors[0].positionErrorMm ?? 0) - 1.5) < 1e-4);
  assert.ok(Math.abs((rev.connectors[0].directionErrorDeg ?? 0) - 180) < 1e-4);

  // Plug access corridor clear (candidate solid sits behind y >= 0, flush at y = 0)
  const clearDoc = await buildPlateDoc({ w: 40, d: 20, h: 10, x: 10, y: 0, z: 0 });
  const cleared = await checkDocModuleInterfaceCompatibility(spec, clearDoc, evaluate, {
    connectors: [
      { id: 'J1', connectorType: 'usb-c', position: [30, 0, 5], direction: [0, -1, 0], up: [0, 0, 1] },
    ],
  });
  assert.equal(cleared.compatible, true, JSON.stringify(cleared.violations));
  assert.equal(cleared.connectors[0].clearanceViolated, false);

  // Connector with clearanceZone checked without candidate geometry must fail (never silently skip clearance check)
  const noGeom = checkModuleInterfaceCompatibility(spec, {
    connectors: [
      { id: 'J1', connectorType: 'usb-c', position: [30, 0, 5], direction: [0, -1, 0], up: [0, 0, 1] },
    ],
  });
  assert.equal(noGeom.compatible, false);
  assert.ok(noGeom.connectors[0].violationCodes.includes('CANDIDATE_GEOMETRY_MISSING'));

  // Plug access corridor blocked by a candidate solid intruding into y in [-12, 0]
  const blockerDoc = await buildPlateDoc({ w: 8, d: 8, h: 6, x: 26, y: -10, z: 2 });
  const blocked = await checkDocModuleInterfaceCompatibility(spec, blockerDoc, evaluate, {
    connectors: [
      { id: 'J1', connectorType: 'usb-c', position: [30, 0, 5], direction: [0, -1, 0], up: [0, 0, 1] },
    ],
  });
  assert.equal(blocked.compatible, false);
  assert.equal(blocked.connectors[0].clearanceViolated, true);
  assert.ok(blocked.connectors[0].violationCodes.includes('CONNECTOR_CLEARANCE_BLOCKED'));
  assert.ok(blocked.connectors[0].intrusionDepthMm > 0);
});

test('keepout & envelope checks: box/cylinder keepouts on tilted frames, mid-face slicing, swallowed keepout, and exact clearance', async () => {
  // Tilted orthonormal frame: normal = [0.6, 0, 0.8], xAxis = [0.8, 0, -0.6] (dot = 0)
  const tiltedFrame = {
    origin: [20, 10, 15] as const,
    normal: [0.6, 0, 0.8] as const,
    xAxis: [0.8, 0, -0.6] as const,
  };
  const spec = exportModuleInterfaceSpec({
    moduleId: 'spatial-bounds',
    name: 'Spatial Bounds',
    envelopes: [
      { id: 'E_AABB', shape: { kind: 'aabb', min: [0, 0, 0], max: [40, 40, 20] }, toleranceMm: 1e-3 },
      { id: 'E_ORIENTED_BOX', shape: { kind: 'box', frame: { origin: [-5, -5, -5], normal: [0, 0, 1], xAxis: [1, 0, 0] }, size: [50, 50, 30] }, toleranceMm: 1e-3 },
      { id: 'E_TILT_CYL', shape: { kind: 'cylinder', frame: { origin: [20, 20, -5], normal: [0, 0, 1], xAxis: [1, 0, 0] }, radius: 35, height: 30 }, toleranceMm: 1e-3 },
    ],
    keepouts: [
      {
        id: 'K_BOX',
        frame: { origin: [10, 10, 12], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        shape: { kind: 'box', size: [6, 6, 4] },
        clearanceMm: 2.0,
      },
      {
        id: 'K_TILT_CYL',
        frame: tiltedFrame,
        shape: { kind: 'cylinder', radius: 3, height: 10 },
        clearanceMm: 1.0,
      },
    ],
  });

  // 1. Clean low plate z=0..8 (distance to K_BOX z=12 is 4.0 mm >= 2.0 mm; far from K_TILT_CYL)
  const cleanPlate = await buildPlateDoc({ w: 30, d: 30, h: 8, x: 5, y: 5, z: 0 });
  const cleanRes = await checkDocModuleInterfaceCompatibility(spec, cleanPlate, evaluate);
  assert.equal(cleanRes.compatible, true, JSON.stringify(cleanRes.violations, null, 2));
  assert.ok(Math.abs(cleanRes.keepouts[0].minClearanceMm - 4.0) < 1e-3);

  // 2. Clearance violation without overlap: plate z=0..10.5 is 1.5 mm from K_BOX (< 2.0 mm required)
  const nearPlate = await buildPlateDoc({ w: 30, d: 30, h: 10.5, x: 5, y: 5, z: 0 });
  const nearRes = await checkDocModuleInterfaceCompatibility(spec, nearPlate, evaluate);
  assert.equal(nearRes.compatible, false);
  assert.equal(nearRes.keepouts[0].intruded, false);
  assert.ok(Math.abs(nearRes.keepouts[0].minClearanceMm - 1.5) < 1e-3);
  assert.ok(nearRes.violations.some(v => v.id === 'K_BOX' && v.code === 'KEEPOUT_CLEARANCE_VIOLATION'));

  // 3. Swallowed keepout + large plate slicing tilted cylinder (all vertices of plate outside K_BOX and K_TILT_CYL!)
  const hugeBlock = await buildPlateDoc({ w: 40, d: 40, h: 20, x: 0, y: 0, z: 0 });
  const hugeRes = await checkDocModuleInterfaceCompatibility(spec, hugeBlock, evaluate);
  assert.equal(hugeRes.compatible, false);
  assert.equal(hugeRes.keepouts[0].intruded, true, 'swallowed K_BOX must be caught by ray-parity containment');
  assert.equal(hugeRes.keepouts[1].intruded, true, 'K_TILT_CYL intersecting large face must be caught');

  // 4. Protruding outside E_AABB by +3 mm in X
  const oversized = await buildPlateDoc({ w: 43, d: 20, h: 5, x: 0, y: 0, z: 0 });
  const overRes = await checkDocModuleInterfaceCompatibility(spec, oversized, evaluate);
  assert.equal(overRes.compatible, false);
  assert.equal(overRes.envelopes[0].status, 'fail');
  assert.ok(Math.abs(overRes.envelopes[0].maxExcessMm - 3.0) < 1e-3);
  assert.ok(overRes.violations.some(v => v.id === 'E_AABB' && v.code === 'OUT_OF_ENVELOPE'));
});

test('mating face checks enforce signed normal orientation, plane offset, and tilted off-origin frames', async () => {
  const tiltedNormal = [0.6, 0, 0.8] as const;
  const spec = exportModuleInterfaceSpec({
    moduleId: 'mating-test',
    name: 'Mating Face Test',
    matingFaces: [
      {
        id: 'MF_TOP',
        origin: [20, 20, 10],
        normal: [0, 0, 1],
        contactMode: 'coplanar',
        clearanceMm: 0,
        planeOffsetToleranceMm: 0.1,
        angleToleranceDeg: 1.0,
      },
      {
        id: 'MF_TILTED',
        origin: [10, 20, 30],
        normal: tiltedNormal,
        contactMode: 'coplanar',
        clearanceMm: 0,
        planeOffsetToleranceMm: 0.1,
        angleToleranceDeg: 1.0,
      },
    ],
  });

  // Exact match passes
  const passRes = checkModuleInterfaceCompatibility(spec, {
    matingFaces: [
      { id: 'f_top', origin: [15, 25, 10], normal: [0, 0, 1] },
      { id: 'f_tilt', origin: [10, 20, 30], normal: tiltedNormal },
    ],
  });
  assert.equal(passRes.compatible, true);

  // Inverted normal (-Z instead of +Z) caught with 180 deg error; shifted tilted face caught with 0.5 mm offset
  const failRes = checkModuleInterfaceCompatibility(spec, {
    matingFaces: [
      { id: 'f_flipped', origin: [20, 20, 10], normal: [0, 0, -1] },
      { id: 'f_shifted', origin: [10 + 0.5 * 0.6, 20, 30 + 0.5 * 0.8], normal: tiltedNormal },
    ],
  });
  assert.equal(failRes.compatible, false);
  assert.ok(failRes.matingFaces[0].violationCodes.includes('MATING_FACE_TILTED'));
  assert.ok(Math.abs((failRes.matingFaces[0].angleErrorDeg ?? 0) - 180) < 1e-4);
  assert.ok(failRes.matingFaces[1].violationCodes.includes('MATING_FACE_OFFSET'));
  assert.ok(Math.abs((failRes.matingFaces[1].offsetErrorMm ?? 0) - 0.5) < 1e-4);
});

test('broken internal contracts are refused with itemized errors instead of silently downgraded to an empty spec', async () => {
  const docA = await buildHostDocA();

  // 1. Version mismatch
  const badVer = validateInterfacesContract({ ...docA.interfaces!, version: 2 as unknown as 1 });
  assert.equal(badVer.valid, false);
  assert.equal(badVer.interfaces, null);
  assert.ok(badVer.errors.some(e => e.code === 'INTERFACE_VERSION_MISMATCH'));
  assert.throws(
    () => exportModuleInterfaceSpec({
      doc: { ...docA, interfaces: { ...docA.interfaces!, version: 2 as unknown as 1 } },
      moduleId: 'm',
      name: 'M',
    }),
    err => err instanceof ModuleInterfaceSpecError && err.code === 'SPEC_CONTRACT_INVALID' && err.errors.some(e => /INTERFACE_VERSION_MISMATCH/.test(e.message)),
  );

  // 2. Negative diameter, zero-vector axis, min > max envelope, negative budget, unknown part ID
  const brokenDoc: StudioDoc = {
    ...docA,
    interfaces: {
      version: 1,
      datums: ['D_MISSING'],
      keepouts: ['K_MISSING'],
      holePatterns: [
        { id: 'H_BAD', diameter: -4, axis: [0, 0, 0], positions: [[10, 10, 0]], parts: ['p_ghost'] },
      ],
      envelopes: [
        { id: 'E_BAD', part: 'p_ghost', min: [50, 0, 0], max: [10, 40, 10] },
      ],
      budgets: { mass: -10, parts: { p_ghost: -5 } },
    },
  };
  const check = validateDocInterfaces(brokenDoc);
  assert.equal(check.valid, false);
  assert.equal(check.interfaces, null);
  const codes = new Set(check.errors.map(e => e.code));
  assert.ok(codes.has('INTERFACE_INVALID_RANGE'));
  assert.ok(codes.has('INTERFACE_ZERO_VECTOR'));
  assert.ok(codes.has('INTERFACE_UNKNOWN_PART'));
  assert.ok(codes.has('INTERFACE_UNKNOWN_DATUM'));
  assert.ok(codes.has('INTERFACE_UNKNOWN_KEEPOUT'));
  assert.throws(
    () => exportModuleInterfaceSpec({ doc: brokenDoc, moduleId: 'm', name: 'M' }),
    err => err instanceof ModuleInterfaceSpecError && err.errors.length >= 6,
  );

  // 3. Non-plane datum (axis) cannot enter spec unchecked
  const axisDatumDoc: StudioDoc = {
    ...docA,
    references: {
      ...docA.references!,
      datums: [
        ...docA.references!.datums,
        { id: 'D_AXIS', name: 'Axis Datum', kind: 'axis', origin: [0, 0, 0], direction: [0, 0, 1] },
      ],
    },
    interfaces: { ...docA.interfaces!, datums: ['D_AXIS'] },
  };
  assert.throws(
    () => exportModuleInterfaceSpec({ doc: axisDatumDoc, moduleId: 'm', name: 'M' }),
    err => err instanceof ModuleInterfaceSpecError && err.code === 'SPEC_UNSUPPORTED_DATUM_KIND',
  );

  // 4. Missing required arrays in raw interfaces contract refused instead of filled with defaults
  const missingArrays = validateInterfacesContract({ version: 1 });
  assert.equal(missingArrays.valid, false);
  assert.equal(missingArrays.interfaces, null);
  assert.ok(missingArrays.errors.length >= 5);

  // 5. Unknown targetPart filter refused instead of silently emitting an empty spec
  assert.throws(
    () => exportModuleInterfaceSpec({ doc: docA, targetPart: 'p_missing', moduleId: 'm', name: 'M' }),
    err => err instanceof ModuleInterfaceSpecError && err.code === 'SPEC_CONTRACT_INVALID',
  );
});

test('tampering detection (schema + payload + non-finite inputs + missing candidate geometry refusal)', () => {
  const spec = exportModuleInterfaceSpec({
    moduleId: 'integrity-check',
    name: 'Integrity Check',
    envelopes: [{ id: 'E1', shape: { kind: 'aabb', min: [0, 0, 0], max: [10, 10, 10] } }],
    keepouts: [{ id: 'K1', frame: { origin: [20, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }, shape: { kind: 'box', size: [5, 5, 5] } }],
    budgets: { maxMassG: 10 },
  });

  // Tamper payload without updating digest
  const tamperedPayload: ModuleInterfaceSpec = {
    ...spec,
    budgets: { maxMassG: 999 },
  };
  assert.equal(verifyModuleInterfaceSpec(tamperedPayload).valid, false);
  assert.equal(validateModuleInterfaceSpec(tamperedPayload).valid, false);
  assert.throws(() => parseModuleInterfaceSpec(JSON.stringify(tamperedPayload)), ModuleInterfaceSpecError);

  // Tamper schema AND recompute digest -> MUST still fail schema check!
  const evilBody = { ...spec, schema: 'evil.schema/v99' };
  const evilSpec = { ...evilBody, digest: computeModuleInterfaceSpecDigest(evilBody) } as unknown as ModuleInterfaceSpec;
  const evilVerify = verifyModuleInterfaceSpec(evilSpec);
  assert.equal(evilVerify.schemaValid, false);
  assert.equal(evilVerify.valid, false);
  assert.equal(validateModuleInterfaceSpec(evilSpec).valid, false);

  // Non-finite inputs refused
  assert.throws(
    () => exportModuleInterfaceSpec({
      moduleId: 'nan-test',
      name: 'NaN Test',
      mountingPatterns: [{ id: 'H1', diameterMm: Number.NaN, axis: [0, 0, 1], positions: [[0, 0, 0]] }],
    }),
    ModuleInterfaceSpecError,
  );
  assert.throws(
    () => exportModuleInterfaceSpec({
      moduleId: 'inf-test',
      name: 'Inf Test',
      envelopes: [{ id: 'E1', shape: { kind: 'aabb', min: [0, 0, 0], max: [Number.POSITIVE_INFINITY, 10, 10] } }],
    }),
    ModuleInterfaceSpecError,
  );

  // Duplicate IDs refused
  assert.throws(
    () => exportModuleInterfaceSpec({
      moduleId: 'dup-test',
      name: 'Dup Test',
      connectors: [
        { id: 'J1', connectorType: 'usb-c', position: [0, 0, 0], direction: [1, 0, 0] },
        { id: 'J1', connectorType: 'usb-c', position: [10, 0, 0], direction: [1, 0, 0] },
      ],
    }),
    err => err instanceof ModuleInterfaceSpecError && err.errors.some(e => e.code === 'SPEC_DUPLICATE_ID'),
  );

  // Missing candidate geometry never falsely passes envelope/keepout/budget checks
  const emptyCandidate = checkModuleInterfaceCompatibility(spec, {});
  assert.equal(emptyCandidate.compatible, false);
  assert.ok(emptyCandidate.violations.some(v => v.category === 'envelope' && v.code === 'CANDIDATE_GEOMETRY_MISSING'));
  assert.ok(emptyCandidate.violations.some(v => v.category === 'keepout' && v.code === 'CANDIDATE_GEOMETRY_MISSING'));
  assert.ok(emptyCandidate.violations.some(v => v.category === 'budget' && v.code === 'CANDIDATE_MASS_MISSING'));

  // Prototype-pollution keys (__proto__, constructor, prototype) refused at top-level and nested paths
  const rawJson = serializeModuleInterfaceSpec(spec);
  const topProtoJson = `{"__proto__":{"polluted":true},${rawJson.slice(1)}`;
  assert.equal(validateModuleInterfaceSpec(JSON.parse(topProtoJson)).valid, false);
  assert.ok(validateModuleInterfaceSpec(JSON.parse(topProtoJson)).errors.some(e => e.code === 'SPEC_INVALID_FIELD' && e.path === 'spec.__proto__'));
  assert.throws(
    () => parseModuleInterfaceSpec(topProtoJson),
    err => err instanceof ModuleInterfaceSpecError && err.errors.some(e => e.code === 'SPEC_INVALID_FIELD' && /__proto__/.test(e.message)),
  );

  const ctorJson = `{"constructor":{"prototype":{"polluted":true}},${rawJson.slice(1)}`;
  assert.equal(validateModuleInterfaceSpec(JSON.parse(ctorJson)).valid, false);
  assert.throws(() => parseModuleInterfaceSpec(ctorJson), ModuleInterfaceSpecError);

  const nestedFrameProtoJson = rawJson.replace('"frame": {', '"frame": {"__proto__": {"polluted": true},');
  const nestedCheck = validateModuleInterfaceSpec(JSON.parse(nestedFrameProtoJson));
  assert.equal(nestedCheck.valid, false);
  assert.ok(nestedCheck.errors.some(e => e.code === 'SPEC_INVALID_FIELD' && e.path === 'spec.frame.__proto__'));
  assert.throws(() => parseModuleInterfaceSpec(nestedFrameProtoJson), ModuleInterfaceSpecError);

  const nestedArrayProtoJson = rawJson.replace('"keepouts": [\n    {', '"keepouts": [\n    {"prototype": {"polluted": true},');
  const arrayCheck = validateModuleInterfaceSpec(JSON.parse(nestedArrayProtoJson));
  assert.equal(arrayCheck.valid, false);
  assert.ok(arrayCheck.errors.some(e => e.code === 'SPEC_INVALID_FIELD' && /keepouts\[0\]\.prototype/.test(e.path)));
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('spec version diff & pinned change-impact assessment report exact breaking vs compatible changes', () => {
  const v1 = exportModuleInterfaceSpec({
    moduleId: 'drive-pod',
    name: 'Drive Pod',
    specVersion: '1.0.0',
    mountingPatterns: [
      { id: 'M4', diameterMm: 4, axis: [0, 0, 1], positions: [[10, 10, 0], [50, 10, 0]] },
    ],
    connectors: [
      { id: 'PWR', connectorType: 'xt30', position: [60, 10, 5], direction: [1, 0, 0] },
    ],
    envelopes: [
      { id: 'BODY', shape: { kind: 'aabb', min: [0, 0, 0], max: [60, 40, 20] } },
    ],
    keepouts: [
      { id: 'FAN', frame: { origin: [20, 20, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] }, shape: { kind: 'cylinder', radius: 8, height: 10 }, clearanceMm: 3.0 },
    ],
    budgets: { maxMassG: 50 },
  });

  const v2 = exportModuleInterfaceSpec({
    moduleId: 'drive-pod',
    name: 'Drive Pod',
    specVersion: '2.0.0',
    mountingPatterns: [
      { id: 'M4', diameterMm: 5, axis: [0, 0, 1], positions: [[10, 10, 0], [52, 10, 0]] },
    ],
    connectors: [
      { id: 'PWR', connectorType: 'xt30', position: [60, 10, 5], direction: [1, 0, 0] },
      { id: 'CAN', connectorType: 'jst-gh-4', position: [60, 25, 5], direction: [1, 0, 0] },
    ],
    envelopes: [
      { id: 'BODY', shape: { kind: 'aabb', min: [0, 0, 0], max: [55, 40, 20] } },
    ],
    keepouts: [
      { id: 'FAN', frame: { origin: [20, 20, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] }, shape: { kind: 'cylinder', radius: 8, height: 10 }, clearanceMm: 1.5 },
    ],
    budgets: { maxMassG: 45 },
  });

  const diff = diffModuleInterfaceSpecs(v1, v2);
  assert.equal(diff.changed, true);
  assert.equal(diff.breaking, true);
  assert.equal(diff.prevSpecVersion, '1.0.0');
  assert.equal(diff.nextSpecVersion, '2.0.0');
  assert.ok(diff.changes.some(c => c.category === 'mounting_pattern' && c.id === 'M4' && c.severity === 'breaking' && /diameter 4 -> 5 mm/.test(c.summary) && /2\.000 mm/.test(c.summary)));
  assert.ok(diff.changes.some(c => c.category === 'connector' && c.id === 'CAN' && c.kind === 'added' && c.severity === 'breaking'));
  assert.ok(diff.changes.some(c => c.category === 'envelope' && c.id === 'BODY' && c.severity === 'breaking' && /shrunk/.test(c.summary)));
  assert.ok(diff.changes.some(c => c.category === 'keepout' && c.id === 'FAN' && c.severity === 'compatible'));
  assert.ok(diff.changes.some(c => c.category === 'budget' && c.id === 'maxMassG' && c.severity === 'breaking'));

  // Assess impact against a replacement design doc pinned to v1
  const pinnedDoc = pinModuleInterfaceSpec(emptyDoc(), v1, { targetPart: 'replacement' });
  const impact = assessPinnedSpecImpact(pinnedDoc, v2);
  assert.equal(impact.impacted, true);
  assert.equal(impact.breaking, true);
  assert.equal(impact.pins.length, 1);
  assert.equal(impact.pins[0].targetPart, 'replacement');
  assert.equal(impact.pins[0].diff.changes.length, diff.changes.length);

  // Unchanged spec reports zero impact
  const noImpact = assessPinnedSpecImpact(pinnedDoc, v1);
  assert.equal(noImpact.impacted, false);
  assert.equal(noImpact.breaking, false);
});
