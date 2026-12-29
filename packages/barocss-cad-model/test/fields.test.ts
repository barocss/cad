import test from 'node:test';
import assert from 'node:assert/strict';
import { carryOver, NODE_EXTRA_FIELDS, rectanglePart, STUDIO_DOC_FIELDS, withNode, type ModelNode, type NodeExtras, type StudioDoc } from '../src/engine/doc';
import { deleteFeature, duplicateBody, moveFeature, replaceRange } from '../src/chat/features';
import { flattenAssembly } from '../src/engine/flatten';
import { readStudioDoc } from '../src/engine/migrate';
import { defaultRender } from '../src/engine/render';
import { defaultDrawing } from '../src/drawing/types';

// Every field a document or a node can hold survives every path that rebuilds one: a field added to the types
// without being carried fails here (the lists are checked against the types at compile time, engine/doc.ts).
// Schema-4 bundles require their own valid fixture; route-bundle-admission.test.ts covers that field.
// Keep every other field required in this legacy schema-3 fixture.
type DocField = Exclude<typeof STUDIO_DOC_FIELDS[number], 'routeBundles'>;
const LEGACY_DOC_FIELDS = STUDIO_DOC_FIELDS.filter((field): field is DocField => field !== 'routeBundles');

/** A legacy document with every legacy field set, and every node extra on some node. */
function full(): StudioDoc {
  let base = rectanglePart(40, 20, 8);
  base = withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 10], radius: 2 });
  base = withNode(base, { kind: 'fillet', parent: { node: 2, side: 'solid' }, edges: ['n1.side0|n1.top'], radius: 1 });
  base = withNode(withNode(base, { kind: 'sketch', profile: 'rectangle', min: [60, 0], max: [70, 10] }), { kind: 'extrude', sketch: 4, height: 5 });
  const extras: { [K in keyof NodeExtras]-?: NonNullable<NodeExtras[K]> } = {
    suppressed: true, id: 'n3', rematched: { 'n1.side0|n1.top': 'n1.side1|n1.top' }, sigs: { 'n1.side0|n1.top': { k: 'line', p: [20, 0, 8], d: [1, 0, 0], s: 40 } }, held: 'test hold', bought: true,
    pluginId: 'test-plugin',
    fallbackSnapshot: { name: 'cached-fillet', capturedAt: '2026-10-18T00:00:00Z', pluginId: 'test-plugin', pluginVersion: '1.0.0' },
  };
  // (The fillet carries every extra; it is held and suppressed, so the part still builds.)
  const nodes = base.nodes.map((n, i) => i === 3 ? { ...n, ...extras } as ModelNode : n);
  const values: { [K in DocField]-?: NonNullable<StudioDoc[K]> } = {
    format: 'barocss-cad-model', schema: 3, nextId: base.nextId!, units: 'mm', parameters: { w: 40, half: 20 },
    parameterMeta: { w: { min: 10, max: 100, dimensionType: 'length', unit: 'mm', label: 'Width' } },
    parameterExpressions: { half: 'w * 0.5' },
    drivenDimensions: { box_height: { kind: 'edge-length', target: { body: { node: 1, side: 'solid' }, edge: 'n1.side0|n1.side1' } } },
    rowSources: { version: 1, rows: [] },
    printPreview: { version: 1, layer: 0, layerHeight: 0.15, supports: false, printed: true },
    configurations: { big: { w: 60 } },
    designTable: { version: 1, nextRowId: 2, rows: [{ rowId: 'cfg_1', id: 'default', name: 'Default', parameters: { w: 40 } }] },
    designForms: [],
    variability: { version: 1, inputs: [{ name: 'width', type: 'number', unit: 'mm', default: 40, bindings: [{ to: 'parameter', part: 'base', parameter: 'w' }] }], variants: [{ name: 'wide', values: { width: 60 } }] }, pendingParts: { p: { doc: rectanglePart(5, 5, 5), rev: 'A', name: 'P' } },
    linkedDesigns: {},
    nodes, outputs: base.outputs, render: { ...defaultRender(), appearances: { b2: { ...defaultRender().defaultAppearance, roughness: 0.3 } } },
    inspectionViews: [{ id: 'inspection-1', name: 'Front inspect', camera: { target: [20, 10, 4], distance: 80, yaw: 0.4, pitch: 0.3, fovY: 0.56, ortho: false }, visibleKeys: ['b2'] }],
    namedSelections: [{ id: 'sel-1', name: 'Main bodies', bodyKeys: ['b2'] }],
    sectionViews: [{ id: 'section-1', name: 'Center X cut', mode: 'plane', planes: [{ normal: [1, 0, 0], offset: 20, axis: 'x' }], active: true, showHatch: true }],
    direct: { sources: { s: 'cube' }, objects: [] }, instances: [{ id: 'i1', name: 'pin', doc: rectanglePart(4, 4, 10), position: [0, 0, 20], rotation: [0, 0, 0] }],
    drawing: defaultDrawing(), bodies: { b2: { color: '#ff0000', faceSigs: {}, facesWas: {} } },
    mates: [{ id: 'm1', kind: 'coincident', a: { part: 'base', face: 'n1.top', sig: { k: 'plane', p: [0, 0, 8], d: [0, 0, 1], s: 0 } }, b: { part: 'i1', face: 'n1.bottom' } }],
    instancePatterns: [{ id: 'pat1', seed: 'i1', count: 2, kind: 'linear', dir: [1, 0, 0], spacing: 10 }],
    instanceMirrors: [],
    assemblyCuts: [{ id: 'cut1', profile: { kind: 'circle', radius: 1 }, at: [0, 0, 24], dir: [0, 0, -1], depth: 'through', targets: ['i1'] }],
    assemblySteps: [{ id: 'step1', name: 'Fit', add: ['i1'], view: { eye: [10, 10, 10], target: [0, 0, 0], up: [0, 0, 1] }, explode: 1 }],
    robot: { version: 1, base: 'i1', joints: { 'base~i1': { lower: -1, upper: 1 } } },
    underlays: [{ id: 'u1', name: 'plate', draft: 'D1', polylines: [[[0, 0], [10, 0]]], texts: [{ at: [0, 0], text: 'A', height: 2.5, angle: 0 }], counts: { LINE: 1, TEXT: 1 } }],
    canvases: [{ id: 'canvas-1', name: 'ref.png', blob: '0'.repeat(64), mimeType: 'image/png', widthPx: 200, heightPx: 100, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }, planeKind: 'xy', offsetX: 5, offsetY: -3, rotationDeg: 15, scale: 0.5, flipX: true, opacity: 0.7 }],
    pcbFitBinding: { revision: '1.0', boardProduct: 'carrier', manifest: null },
    checks: [{ expr: 'w >= 10', passed: true, lhs: 40, rhs: 10 }],
    barocadStudies: [{ name: 'static-1', material: 'aluminum', fixes: ['bottom'], loads: [{ forceN: 100, on: 'top' }] }],
    derivedLinks: [],
    mateConnectors: [],
    frameIsolation: 'shared',
    publishedElements: [],
    contactSets: { enabled: false, pairs: [] },
    displayStates: [{ id: 'ds-1', name: 'Default', bodies: { b2: { hidden: false } } }],
    activeDisplayStateId: 'ds-1',
    assemblyPositions: [{ id: 'pos-1', name: 'Home', occurrences: {} }],
    activeAssemblyPositionId: 'pos-1',
    explodedViews: [{ id: 'exp-1', name: 'Exploded', explodeFactor: 0.5 }],
    manufacturingSetups: [],
    procurement: { version: 1, items: [] },
    simulation: {
      version: 1,
      material: 'aluminum-6061',
      fixedFaces: [{ bodyKey: 'b2', face: 'n1.side0', centroid: [0, 10, 4], normal: [-1, 0, 0] }],
      loads: [{ id: 'load-1', target: { bodyKey: 'b2', face: 'n1.top', centroid: [20, 10, 8], normal: [0, 0, 1] }, magnitudeN: 250, direction: '-z' }],
      gravity: false,
      targetSafetyFactor: 2,
      displayField: 'vonMises',
      meshDivisions: 10,
      telemetryBindings: [{
        id: 'twin-1',
        label: 'Bearing Bore Temp',
        protocol: 'mqtt',
        topic: 'factory/cell1/bearing/temp',
        unit: '°C',
        target: { bodyKey: 'b2', face: 'n1.top', centroid: [20, 10, 8], normal: [0, 0, 1] },
        minValue: 20,
        maxValue: 100,
        warningThreshold: 72,
        criticalThreshold: 85,
      }],
    },
    pcb: {
      version: 1,
      fileName: 'carrier.kicad_pcb',
      sourceDigest: '0'.repeat(64),
      thicknessMM: 1.6,
      boardBoundsMM: { min: [0, 0, 0], max: [40, 20, 1.6] },
      originOffsetMM: [0, 0],
      boardSketchNodeIndex: 0,
      boardEndNodeIndex: 1,
      boardBodyKey: 'b2',
      titleBlock: { title: 'Test Carrier', revision: '1.0', comments: {} },
      textVariables: {},
      drills: { includeCutouts: true, includeThruHoles: true, includeNpThruHoles: true, includeCastellations: true, includeVias: false },
      layers: [{ name: 'F.Cu', kind: 'copper', zMM: 1.62, color: [0.95, 0.58, 0.14], opacity: 0.92, visible: true }],
      holes: [{ id: 'MH1', kind: 'np_thru_hole', shape: 'circle', refdes: 'MH1', centerMM: [5, 5], diameterMM: 3.2, sizeMM: [3.2, 3.2], angleDeg: 0, selected: true, castellated: false, tag: 'hole_MH1_1', faceName: 'n1.side[hole_MH1_1_0]' }],
      components: [{ id: 'U1', refdes: 'U1', value: 'MCU', footprint: 'Package_QFP:LQFP-48', instanceId: 'pcb_comp_U1', side: 'F.Cu', positionMM: [20, 10, 1.6], angleDeg: 0, heightMM: 1.4, sourceKind: 'parametric' }],
      xRaySubstrate: false,
    },
    brief: { version: 1, process: { value: 'fdm', basis: 'stated', source: 'printed' } },
    ecrs: { version: 1, ecrs: [] },
    baselines: { version: 1, baselines: [] },
    interfaces: { version: 1, datums: [], keepouts: [], holePatterns: [], envelopes: [], budgets: { mass: 100 } },
    pinnedModuleInterfaces: [],
    drafts: { version: 1, drafts: [{ id: 'F1', from: { image: 'a' }, nodes: ['n1'], dims: [{ name: 'width', label: 'w', value: 10, basis: 'scaled', drive: { kind: 'scale', nodes: ['n0'], about: [0, 0] } }] }] },
    references: { version: 1, references: [{ id: 'ref1', name: 'board', source: { mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3] } }, at: { position: [0, 0, 0], rotation: [0, 0, 0] } }], datums: [], keepouts: [] },
    questions: { version: 1, batches: [{ n: 1, questions: [{ id: 'q1', text: 'Material?', kind: 'text', blocks: { field: 'material' } }], status: 'open' }] },
    requirements: [{ id: 'R1', source: '40 long', hard: true, basis: 'assumed', confirmed: { by: 'user', at: '2026-10-18T00:00:00Z' }, check: { op: '==', query: { fn: 'bbox', axis: 'x' }, value: 40, tol: 0.1 } }],
    proposals: [{ id: 'P1', title: 'thicker', status: 'rejected', by: { agent: 'chat' }, at: '2026-10-18T00:00:00Z', base: '00000000', ops: [], summary: 'no change',
      risk: { level: 'low', features_touched: 0, references_broken: 0, hard_requirements_changed: [], approval: [] } }],
    rejectedCandidates: [],
    history: [{ id: 'h1', at: '2026-10-18T00:00:00Z', kind: 'prompt', by: { agent: 'chat' }, prompt: 'a plate' }],
    operatorTickets: [{
      schema: 'barocss.operator-ticket/v1',
      id: 'ot_test_1',
      action: 'measure',
      status: 'issued',
      issuedAt: '2026-10-18T00:00:00.000Z',
      issuedBy: { kind: 'agent', id: 'cad-agent' },
      dueAt: '2026-10-19T00:00:00.000Z',
      pin: {
        designRevision: '0'.repeat(64),
        partId: 'base',
        measurementPoint: { id: 'mp_width', datum: 'datum-A' },
        pinDigest: '1'.repeat(64),
      },
      instruction: 'Measure plate width with calibrated calipers.',
      expected: { kind: 'numeric', value: 40, unit: 'mm', tolerance: 0.2, allowableMin: 39.8, allowableMax: 40.2 },
      safetyCheck: {
        status: 'pass',
        checkedAt: '2026-10-18T00:00:00.000Z',
        findings: [],
        limits: {
          maxTemperatureC: 300,
          maxBedTemperatureC: 120,
          maxForceN: 500,
          maxTorqueNm: 50,
          maxProbeSpeedMmS: 50,
          maxVoltageV: 48,
          maxPressureBar: 10,
          maxDimensionMM: 2000,
          minDimensionMM: -2000,
          maxBuildEnvelopeMM: [500, 500, 500],
          warningRatio: 0.85,
          tightToleranceWarningMM: 0.005,
          looseToleranceRatioWarning: 0.5,
        },
      },
      trace: [],
      digest: '2'.repeat(64),
    }],
    libraries: [{ library: { format: 'barocss-cad-library', version: 1, id: 'mine', name: 'Mine', libraryVersion: '1.0.0', units: 'mm', parts: [{ id: 'p', name: 'P', parameters: { w: { value: 5, source: 'test' } }, recipe: [{ id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ expr: 'w' }, 5] }, { id: 'b', kind: 'extrude', sketch: 's', height: 5 }] }] }, authoredBy: 'agent', confirmed: false }],
    process: 'injection',
    printer: 'fdm-256',
    print: { direction: [0, 0, 1] }, mould: { version: 1, pull: [0, 0, 1], finish: 'pm-t1' }, machining: { version: 1, stock: [{ id: 'B1', kind: 'block', size: [100, 60, 25], source: 'the shop' }], allowance: 1 }, casting: { version: 1, machined: ['n1.top'], machiningAllowance: 2, shrink: 0.013 }, frames: { version: 1, stock: [{ id: 'S6', length: 6000, section: 'RHS 40×40×3', source: 'the shop' }], kerf: 2, sections: [{ id: 'R40', section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 0 }, source: 'the shop' }] }, fits: { version: 1, tables: [{ id: 't', rows: [{ class: 'H7', over: 18, upTo: 30, upper: 0.021, lower: 0, estimate: true }] }], faces: [{ face: 'n0.side0#1', class: 'H7' }], pairs: [] }, bearings: { version: 1, rows: [{ id: '6204', bore: 20, outside: 47, width: 14, chamfer: 1, estimate: true }] }, orings: { version: 1, rows: [{ id: '214', insideDiameter: 24.99, crossSection: 3.53, estimate: true }] }, rings: { version: 1, rows: [{ id: 'DIN471-20', shaftDiameter: 20, grooveDiameter: 19, grooveWidth: 1.3, estimate: true }] }, fasteners: { version: 1, rows: [{ id: 'F1', kind: 'socket-screw', size: 'M6', length: 20, source: 'a test row' }] }, castingRules: { version: 1, rows: [{ id: 'die-casting.draftMinDeg', process: 'die-casting', key: 'draftMinDeg', value: 1, unit: 'deg', description: 'a test limit', source: 'a test row' }] }, mounts: { version: 1, rows: [{ id: 'nema17', type: 'motor', holes: { pattern: 'square', spacing: 31, diameter: 3.4 }, pilot: 22, pilotDepth: 2, shaft: 5, shaftHeight: 0, clearance: 0.5, source: 'a test row' }] }, fastenerSizes: { version: 1, rows: [{ id: 'M6', d: 6, pitch: 1, s: 10, k: 4, m: 5.2, dk: 10, ks: 6, socket: 5, wd1: 6.4, wd2: 12, wh: 1.6, cdk: 13.44, ck: 3.72, csocket: 4, tap: 5, lengths: [12, 16], capLengths: [10, 12], cskLengths: [8, 10], clearance: [6.4, 6.6, 7], source: 'a test row' }] }, drives: { version: 1, rows: [{ kind: 'chain', id: 'chain-a', pitch: 12.7, rollerDiameter: 8.51, estimate: true }] }, connectors: { version: 1, rows: [{ id: 'usb-c', opening: { shape: 'stadium', width: 8.34, height: 2.56, depth: 6.2 }, estimate: true }] },
  };
  return values as StudioDoc;
}
/** The document's own fields (not the model's): kept as they were. */
const OWN = LEGACY_DOC_FIELDS.filter(k => !['nodes', 'outputs', 'nextId', 'schema'].includes(k));
function assertKept(what: string, before: StudioDoc, after: StudioDoc, own: readonly DocField[] = OWN) {
  for (const k of LEGACY_DOC_FIELDS) assert.ok(after[k] !== undefined, `${what}: ${k} dropped`);
  for (const k of own) assert.deepEqual(after[k], before[k], `${what}: ${k} changed`);
  const fillet = after.nodes.find(n => n.id === 'n3');
  if (fillet) for (const f of NODE_EXTRA_FIELDS) assert.ok(fillet[f] !== undefined, `${what}: the fillet's ${f} dropped`);
}

test('fields: every document and node field survives carry-over, delete, move, duplicate, replace, save and open', () => {
  const doc = full();
  // A command built on an evaluated document older than this one (none of the document's own fields).
  const was: StudioDoc = { format: doc.format, schema: doc.schema, units: doc.units, parameters: doc.parameters, nodes: doc.nodes, outputs: doc.outputs, nextId: doc.nextId };
  assertKept('carry-over', doc, carryOver(withNode(was, { kind: 'translate', parent: { node: 5, side: 'solid' }, offset: [1, 0, 0] }), was, doc));
  // (The separate box goes: its looks, if any, with it; everything else stays.)
  const del = deleteFeature(doc, 5); assert.ok('doc' in del, JSON.stringify(del));
  assertKept('delete', doc, del.doc);
  const moved = moveFeature(doc, 5, -1); assert.ok('doc' in moved, JSON.stringify(moved));
  assertKept('move', doc, moved.doc);
  assertKept('duplicate', doc, duplicateBody(doc, { node: 5, side: 'solid' }, [0, 30, 0]).doc, OWN.filter(k => k !== 'bodies'));
  assertKept('replace', doc, replaceRange(doc, 4, 2, [{ kind: 'sketch', profile: 'rectangle', min: [60, 0], max: [72, 10] }, { kind: 'extrude', sketch: 4, height: 5 }]));
  for (const schema of [3]) {
    const read = readStudioDoc(JSON.stringify({ ...doc, schema })); assert.ok('doc' in read, JSON.stringify(read));
    assertKept(`save and open (schema ${schema})`, doc, read.doc);
  }
});

test('fields: an instance\'s node extras survive flattening, their names moved with the ids', () => {
  const part = full(), asm: StudioDoc = { ...rectanglePart(50, 50, 2), instances: [{ id: 'a', name: 'A', doc: part, position: [0, 0, 0], rotation: [0, 0, 0] }] };
  const flat = flattenAssembly(asm), fillet = flat.nodes.find(n => n.kind === 'fillet')!;
  for (const f of NODE_EXTRA_FIELDS) assert.ok(fillet[f] !== undefined, `flatten: ${f} dropped`);
  const shifted = (fillet as { edges: string[] }).edges[0];
  assert.ok(fillet.sigs![shifted], `the signature is under the shifted name ${shifted}: ${Object.keys(fillet.sigs!)}`);
  assert.ok(fillet.rematched![shifted], 'the mark too');
});

test('fields: a change built on the document itself keeps what it cleared (not carried back from the document)', () => {
  const doc = full(), was: StudioDoc = { format: doc.format, schema: doc.schema, units: doc.units, parameters: doc.parameters, nodes: doc.nodes.slice(), outputs: doc.outputs, nextId: doc.nextId };
  // Every look cleared (show all bodies), the model untouched.
  const cleared: StudioDoc = { ...doc }; delete cleared.bodies;
  assert.equal(carryOver(cleared, was, doc).bodies, undefined);
  // A feature added to the document and its requirements removed: the model changed, the rest the document's.
  const added: StudioDoc = { ...withNode(doc, { kind: 'translate', parent: { node: 5, side: 'solid' }, offset: [1, 0, 0] }) }; delete added.requirements;
  assert.equal(carryOver(added, was, doc).requirements, undefined);
  assert.equal(carryOver(added, was, doc).history, doc.history);
});
