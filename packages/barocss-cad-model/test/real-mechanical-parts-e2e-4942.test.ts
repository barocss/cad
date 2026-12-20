import assert from 'node:assert/strict';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import {
  brepMassProperties,
  brepSurfaceArea,
  checkBrep,
  exportStep,
  importStep,
  type Brep,
} from '@barocss/cad';
import { withLook } from '../src/app/bodies';
import { commandById, type Ctx, type Values } from '../src/app/commands';
import { extrudeCommand, pipeCommand, revolveCommand } from '../src/app/profileCommands';
import { emptyDoc, withNode, type BodyRef, type DocPlane, type LoopSegment, type SketchNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps, type BodyResult } from '../src/engine/evaluate';
import { openProfileOf, profileOf } from '../src/sketch/loops';
import { standardPlane } from '../src/sketch/plane';
import type { SketchShape } from '../src/sketch/types';

const XZ_PLANE: DocPlane = standardPlane('xz');
const YZ_PLANE: DocPlane = standardPlane('yz');

function evalBodies(doc: StudioDoc, label: string): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, `${label} evaluateDoc failed: ${res.ok ? '' : `${res.error.title}: ${res.error.detail ?? res.error.hint ?? ''}`}`);
  return res.bodies;
}

function makeStudioCtx(
  doc: StudioDoc,
  selection: Ctx['selection'] = { bodies: [], faces: [], edges: [], sketches: [] },
): Ctx {
  const bodies = doc.nodes.some(n => n.kind !== 'sketch' && n.kind !== 'offset-plane')
    ? evalBodies(doc, 'makeStudioCtx')
    : [];
  // Always populate extrudeJoinLooks just like live CAD Studio!
  const looksDoc = bodies[0] ? withLook(doc, bodies[0], { name: 'Main Part' }) : doc;
  return {
    doc,
    bodies,
    extrudeJoinLooks: looksDoc,
    selection,
  };
}

function countNonManifoldAndBoundaryEdges(brep: Brep): { nonManifold: number; boundary: number } {
  const counts = new Map<string, number>();
  for (const e of brep.edges) counts.set(e.id, 0);
  for (const ce of brep.coedges) counts.set(ce.edge, (counts.get(ce.edge) ?? 0) + 1);
  let nonManifold = 0;
  let boundary = 0;
  for (const c of counts.values()) {
    if (c < 2) boundary++;
    else if (c > 2) nonManifold++;
  }
  return { nonManifold, boundary };
}

interface PartVerificationMetrics {
  readonly partName: string;
  readonly buildMs: number;
  readonly rebuildMs: number;
  readonly stepRoundtripMs: number;
  readonly initialVolumeMM3: number;
  readonly rebuiltVolumeMM3: number;
  readonly stepVolumeMM3: number;
  readonly stepRelDeltaPct: number;
  readonly faceCount: number;
  readonly edgeCount: number;
}

const BENCHMARK_METRICS: PartVerificationMetrics[] = [];

function verifyMechanicalPartAndStepRoundtrip(opts: {
  partName: string;
  buildInitial: () => StudioDoc;
  mutateUpstream: (doc: StudioDoc) => StudioDoc;
  verifyVolumes?: (initialVol: number, rebuiltVol: number) => void;
  selectSolidOutput?: (outputs: ReturnType<typeof partBreps>) => ReturnType<typeof partBreps>[number];
}): PartVerificationMetrics {
  const t0 = performance.now();
  const initialDoc = opts.buildInitial();
  const initialBodies = evalBodies(initialDoc, `${opts.partName} (initial)`);
  const initialBreps = partBreps(initialDoc);
  const buildMs = performance.now() - t0;

  assert.ok(initialBodies.length >= 1, `${opts.partName}: expected >= 1 body`);
  const initialOut = opts.selectSolidOutput ? opts.selectSolidOutput(initialBreps) : initialBreps[initialBreps.length - 1];
  assert.ok(initialOut, `${opts.partName}: missing primary solid B-Rep output`);

  const strictInitial = checkBrep(initialOut.brep, { strict: true });
  assert.equal(
    strictInitial.valid,
    true,
    `${opts.partName} initial B-Rep failed strict check: ${strictInitial.issues.join('; ')}`,
  );
  const initialEdgeTopology = countNonManifoldAndBoundaryEdges(initialOut.brep);
  assert.equal(initialEdgeTopology.nonManifold, 0, `${opts.partName} initial B-Rep has non-manifold edges`);
  assert.equal(initialEdgeTopology.boundary, 0, `${opts.partName} initial B-Rep is not watertight (open boundary edges)`);

  const initialMass = brepMassProperties(initialOut.brep, 1);
  const initialArea = brepSurfaceArea(initialOut.brep);
  assert.ok(Number.isFinite(initialMass.volume) && initialMass.volume > 1, `${opts.partName} invalid initial volume: ${initialMass.volume}`);
  assert.ok(Number.isFinite(initialArea) && initialArea > 1, `${opts.partName} invalid initial area: ${initialArea}`);
  assert.ok(initialMass.centroid.every(Number.isFinite), `${opts.partName} non-finite centroid`);
  assert.ok(initialMass.inertia.flat().every(Number.isFinite), `${opts.partName} non-finite inertia tensor`);

  // Upstream parametric edit & full rebuild
  const t1 = performance.now();
  const rebuiltDoc = opts.mutateUpstream(initialDoc);
  const rebuiltBodies = evalBodies(rebuiltDoc, `${opts.partName} (upstream rebuild)`);
  const rebuiltBreps = partBreps(rebuiltDoc);
  const rebuildMs = performance.now() - t1;

  assert.ok(rebuiltBodies.length >= 1, `${opts.partName}: expected >= 1 body after upstream rebuild`);
  const rebuiltOut = opts.selectSolidOutput ? opts.selectSolidOutput(rebuiltBreps) : rebuiltBreps[rebuiltBreps.length - 1];
  assert.ok(rebuiltOut, `${opts.partName}: missing primary solid B-Rep after upstream rebuild`);

  const strictRebuilt = checkBrep(rebuiltOut.brep, { strict: true });
  assert.equal(
    strictRebuilt.valid,
    true,
    `${opts.partName} rebuilt B-Rep failed strict check: ${strictRebuilt.issues.join('; ')}`,
  );
  const rebuiltEdgeTopology = countNonManifoldAndBoundaryEdges(rebuiltOut.brep);
  assert.equal(rebuiltEdgeTopology.nonManifold, 0, `${opts.partName} rebuilt B-Rep has non-manifold edges`);
  assert.equal(rebuiltEdgeTopology.boundary, 0, `${opts.partName} rebuilt B-Rep has open boundary edges`);

  const rebuiltMass = brepMassProperties(rebuiltOut.brep, 1);
  assert.ok(Number.isFinite(rebuiltMass.volume) && rebuiltMass.volume > 1, `${opts.partName} invalid rebuilt volume`);
  assert.ok(Math.abs(rebuiltMass.volume - initialMass.volume) > 1, `${opts.partName} upstream edit must meaningfully change volume`);
  opts.verifyVolumes?.(initialMass.volume, rebuiltMass.volume);

  // STEP AP214 export + re-import watertightness & < 1% volume delta
  const t2 = performance.now();
  const stepText = exportStep(rebuiltOut.brep, { name: opts.partName });
  assert.ok(stepText.includes('AUTOMOTIVE_DESIGN'), `${opts.partName}: expected AP214 AUTOMOTIVE_DESIGN schema`);
  const reimported = importStep(stepText);
  const stepRoundtripMs = performance.now() - t2;

  const strictStep = checkBrep(reimported, { strict: true });
  assert.equal(
    strictStep.valid,
    true,
    `${opts.partName} re-imported STEP failed strict B-Rep check: ${strictStep.issues.join('; ')}`,
  );
  const stepEdgeTopology = countNonManifoldAndBoundaryEdges(reimported);
  assert.equal(stepEdgeTopology.nonManifold, 0, `${opts.partName} re-imported STEP has non-manifold edges`);
  assert.equal(stepEdgeTopology.boundary, 0, `${opts.partName} re-imported STEP is not watertight`);

  const stepMass = brepMassProperties(reimported, 1);
  assert.ok(Number.isFinite(stepMass.volume) && stepMass.volume > 1, `${opts.partName} invalid STEP volume`);
  assert.ok(stepMass.centroid.every(Number.isFinite), `${opts.partName} non-finite STEP centroid`);
  const relDelta = Math.abs(stepMass.volume - rebuiltMass.volume) / rebuiltMass.volume;
  assert.ok(
    relDelta < 0.01,
    `${opts.partName} STEP volume delta ${(relDelta * 100).toFixed(4)}% >= 1% (native=${rebuiltMass.volume}, step=${stepMass.volume})`,
  );

  const metrics: PartVerificationMetrics = {
    partName: opts.partName,
    buildMs,
    rebuildMs,
    stepRoundtripMs,
    initialVolumeMM3: initialMass.volume,
    rebuiltVolumeMM3: rebuiltMass.volume,
    stepVolumeMM3: stepMass.volume,
    stepRelDeltaPct: relDelta * 100,
    faceCount: rebuiltOut.brep.faces.length,
    edgeCount: rebuiltOut.brep.edges.length,
  };
  BENCHMARK_METRICS.push(metrics);
  return metrics;
}

// ============================================================================
// Task 1 Verification: Unattached Sketch Extrude & Revolve Boolean Unblocking
// ============================================================================

test('#4942 Task 1: unattached sketches on XZ, YZ, Offset Plane, and XY (with extrudeJoinLooks set!) expose & execute Extrude/Revolve Join, Cut, and Intersect', () => {
  // Base revolved cylinder (family === 'brep', centered around Z-axis: R=15, Z=[0..40])
  let doc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [15, 40],
    plane: XZ_PLANE,
  });
  doc = withNode(doc, { kind: 'revolve', sketch: 0, axis: 'y', angle: 360 });

  // 1a. Unattached XY rectangle on a non-upright B-Rep solid WITH ctx.extrudeJoinLooks set:
  // Previously locked to ONLY [{ value: 'new', label: 'New body' }]!
  const xyRectDoc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-6, -6],
    max: [6, 6],
    plane: { origin: [0, 0, 40], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  const xyCtx = makeStudioCtx(xyRectDoc, { bodies: [], faces: [], edges: [], sketches: [2] });
  const xyDefaults = extrudeCommand.defaults!(xyCtx);
  const xyOpField = extrudeCommand.fields!(xyCtx, xyDefaults).find(f => f.key === 'op');
  assert.ok(xyOpField?.kind === 'choice');
  assert.deepEqual(xyOpField.options.map(o => o.value), ['join', 'new', 'cut']);

  // Cut 10 mm down into top of revolved cylinder (removes 12*12*10 = 1440 mm³)
  const xyCutDoc = extrudeCommand.build!(xyCtx, { ...xyDefaults, h: 10, op: 'cut' });
  const xyCutVol = evalBodies(xyCutDoc, 'XY unattached rectangle cut')[0].volume!;
  assert.ok(Math.abs(xyCutVol - (Math.PI * 225 * 40 - 1440)) < 1);

  // 1b. Unattached YZ sketch slicing through cylinder -> Extrude Cut Through all (cuts BOTH +X and -X halves!)
  const yzHoleDoc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    center: [0, 20],
    radius: 4,
    plane: YZ_PLANE,
  });
  const yzCtx = makeStudioCtx(yzHoleDoc, { bodies: [], faces: [], edges: [], sketches: [2] });
  const yzDefaults = extrudeCommand.defaults!(yzCtx);
  const yzOpField = extrudeCommand.fields!(yzCtx, yzDefaults).find(f => f.key === 'op');
  assert.ok(yzOpField?.kind === 'choice');
  assert.deepEqual(yzOpField.options.map(o => o.value), ['join', 'new', 'cut']);

  const yzThroughCutDoc = extrudeCommand.build!(yzCtx, { ...yzDefaults, op: 'cut', depth: 'through' });
  const yzThroughBodies = evalBodies(yzThroughCutDoc, 'YZ midplane through-all cut');
  assert.equal(yzThroughBodies.length, 1);
  assert.ok(yzThroughBodies[0].volume! < Math.PI * 225 * 40 - Math.PI * 16 * 26);

  // 1c. Unattached XZ sketch -> Revolve Join, Cut (O-ring groove), and Intersect!
  const xzGrooveDoc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [12, 18],
    max: [17, 22],
    plane: XZ_PLANE,
  });
  const xzRevCtx = makeStudioCtx(xzGrooveDoc, { bodies: [], faces: [], edges: [], sketches: [2] });
  const revDefs = revolveCommand.defaults!(xzRevCtx);
  assert.equal(revDefs.op, 'new');
  const revOpField = revolveCommand.fields!(xzRevCtx, revDefs).find(f => f.key === 'op');
  assert.ok(revOpField?.kind === 'choice');
  assert.deepEqual(revOpField.options.map(o => o.value), ['join', 'new', 'cut', 'intersect']);

  // Revolve Cut removes annulus r=[12..15], h=4 -> π*(15^2 - 12^2)*4 = 324π
  const revCutDoc = revolveCommand.build!(xzRevCtx, { ...revDefs, op: 'cut' });
  const revCutBodies = evalBodies(revCutDoc, 'XZ Revolve Cut O-ring groove');
  assert.equal(revCutBodies.length, 1);
  assert.ok(Math.abs(revCutBodies[0].volume! - (Math.PI * 225 * 40 - Math.PI * 81 * 4)) < 1);

  // Revolve Join adds outer collar r=[15..17], h=4 -> π*(17^2 - 15^2)*4 = 256π
  const revJoinDoc = revolveCommand.build!(xzRevCtx, { ...revDefs, op: 'join' });
  const revJoinBodies = evalBodies(revJoinDoc, 'XZ Revolve Join collar');
  assert.equal(revJoinBodies.length, 1);
  assert.ok(Math.abs(revJoinBodies[0].volume! - (Math.PI * 225 * 40 + Math.PI * 64 * 4)) < 1);

  // Revolve Intersect keeps only shared annulus r=[12..15], h=4 -> 324π
  const revIntersectDoc = revolveCommand.build!(xzRevCtx, { ...revDefs, op: 'intersect' });
  const revIntersectBodies = evalBodies(revIntersectDoc, 'XZ Revolve Intersect');
  assert.equal(revIntersectBodies.length, 1);
  assert.ok(Math.abs(revIntersectBodies[0].volume! - Math.PI * 81 * 4) < 1);
});

// ============================================================================
// Task 2 Verification: Mixed Open+Closed Sketch & Multi-Region Revolve Support
// ============================================================================

test('#4942 Task 2: mixed sketch (Slot + Polygon + open 3-Point Arc + open Spline) finishes with closed regions intact and Revolves single or all regions cleanly', () => {
  const mixedShapes: SketchShape[] = [
    // Region 1 (index 0): vertical closed Slot at X=12, Y=[4..14], R=3 (area = 10*6 + π*9 = 60 + 9π)
    { kind: 'slot', a: [12, 4], b: [12, 14], r: 3 },
    // Region 2 (index 1): closed rectangular/trapezoid Polygon at X=[22..28], Y=[4..12] (area = 6*8 = 48)
    { kind: 'polygon', closed: true, points: [[22, 4], [28, 4], [28, 12], [22, 12]] },
    // Open 3-Point Arc (dangling curve)
    { kind: 'polygon', closed: false, points: [[5, 24], [18, 24]], bulges: [0.45, 0] },
    // Open Cubic Bézier / Spline (dangling curve)
    { kind: 'bezier', poles: [[5, 30], [12, 36], [22, 26], [30, 32]] },
  ];

  // Both openProfileOf (Finish Sketch path!) and profileOf must keep both closed regions without marking sketch open!
  const finished = openProfileOf(mixedShapes, XZ_PLANE);
  assert.ok('node' in finished, `openProfileOf failed on mixed sketch: ${'error' in finished ? finished.error : ''}`);
  assert.notEqual('closed' in finished.node ? finished.node.closed : undefined, false, 'mixed sketch with closed regions must not be marked open');
  assert.equal(finished.node.regions?.length, 1, 'expected main Slot + 1 additional Polygon region');

  const sketchOnXz: SketchNode = { ...finished.node, plane: XZ_PLANE };
  const doc = withNode(emptyDoc(), sketchOnXz);
  const ctxAll = makeStudioCtx(doc, { bodies: [], faces: [], edges: [], sketches: [0] });

  assert.equal(revolveCommand.available(ctxAll).ok, true);
  const defsAll = revolveCommand.defaults!(ctxAll);
  assert.equal(defsAll.region, 'all');
  const regionField = revolveCommand.fields!(ctxAll, defsAll).find(f => f.key === 'region');
  assert.ok(regionField?.kind === 'choice');
  assert.deepEqual(regionField.options.map(o => o.value), ['all', '0', '1']);

  // 1. Revolve All regions -> 2 watertight revolved rings (Slot ring + Polygon ring), zero CAPABILITY failure!
  const builtAll = revolveCommand.build!(ctxAll, defsAll);
  const bodiesAll = evalBodies(builtAll, 'Revolve All regions on mixed sketch');
  assert.equal(bodiesAll.length, 2);
  const expectedSlotRingVol = 2 * Math.PI * 12 * (60 + 9 * Math.PI);
  const expectedPolyRingVol = 2 * Math.PI * 25 * 48;
  const totalVol = bodiesAll.reduce((acc, b) => acc + (b.volume ?? 0), 0);
  assert.ok(Math.abs(totalVol - (expectedSlotRingVol + expectedPolyRingVol)) / totalVol < 2e-3);

  // 2. Pre-picked single region via ctx.selection.profileRegions (Region 2 = Polygon only!)
  const ctxPrePicked = makeStudioCtx(doc, {
    bodies: [],
    faces: [],
    edges: [],
    sketches: [0],
    profileRegions: { sketch: 0, indices: [1] },
  });
  const defsRegion1 = revolveCommand.defaults!(ctxPrePicked);
  assert.equal(defsRegion1.region, '1', 'pre-picked profileRegions index 1 must default region to "1"');
  const builtRegion1 = revolveCommand.build!(ctxPrePicked, defsRegion1);
  const bodiesRegion1 = evalBodies(builtRegion1, 'Revolve pre-picked Region 2');
  assert.equal(bodiesRegion1.length, 1);
  assert.ok(Math.abs(bodiesRegion1[0].volume! - expectedPolyRingVol) / expectedPolyRingVol < 1e-3);
});

// ============================================================================
// Task 3: 10-Part Real Mechanical Engineering E2E B-Rep Kernel Torture Suite
// ============================================================================

test('#4942 Part 1/10: Heavy-Duty L-Bracket (L-extrude -> inner/outer fillets -> 2x counterbored holes -> triangular stiffening rib -> T=8->10mm rebuild + STEP AP214)', () => {
  verifyMechanicalPartAndStepRoundtrip({
    partName: 'HeavyDuty_L_Bracket',
    buildInitial: () => {
      const base: StudioDoc = {
        ...emptyDoc(),
        parameters: { T: 8, L1: 60, L2: 52, W: 44 },
      };
      // 1. Extruded L-profile on XY (Z = 0..44)
      let doc = withNode(base, {
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [{ parameter: 'L1' }, 0] },
          { kind: 'line', start: [{ parameter: 'L1' }, { parameter: 'T' }] },
          { kind: 'line', start: [{ parameter: 'T' }, { parameter: 'T' }] },
          { kind: 'line', start: [{ parameter: 'T' }, { parameter: 'L2' }] },
          { kind: 'line', start: [0, { parameter: 'L2' }] },
        ],
      });
      doc = withNode(doc, { kind: 'extrude', sketch: 0, height: { parameter: 'W' } });

      // Find inner bend edge at (8, 8) and outer corner edge at (0, 0)
      const b0 = evalBodies(doc, 'L-Bracket base')[0];
      const innerEdge = b0.mesh.edges.find(
        e => e.straight && Math.hypot(e.a[0] - 8, e.a[1] - 8) < 0.2 && Math.hypot(e.b[0] - 8, e.b[1] - 8) < 0.2,
      );
      const outerEdge = b0.mesh.edges.find(
        e => e.straight && Math.hypot(e.a[0], e.a[1]) < 0.2 && Math.hypot(e.b[0], e.b[1]) < 0.2,
      );
      assert.ok(innerEdge?.names[0] && outerEdge?.names[0], 'expected inner and outer L-bend edges');

      // 2. Fillet inner bend (R3) & outer corner (R6)
      doc = withNode(doc, {
        kind: 'fillet',
        parent: { node: 1, side: 'solid' },
        edges: [innerEdge.names[0]],
        radius: 3,
      });
      doc = withNode(doc, {
        kind: 'fillet',
        parent: { node: 2, side: 'solid' },
        edges: [outerEdge.names[0]],
        radius: 6,
      });

      // 3. Two M6 counterbored mounting holes through horizontal leg (y = T -> y = 0)
      doc = withNode(doc, {
        kind: 'hole',
        parent: { node: 3, side: 'solid' },
        axis: 'y',
        side: 'max',
        center: [42, 12],
        radius: 3.3,
        counterbore: { diameter: 11, depth: 3.5 },
      });
      doc = withNode(doc, {
        kind: 'hole',
        parent: { node: 4, side: 'solid' },
        axis: 'y',
        side: 'max',
        center: [42, 32],
        radius: 3.3,
        counterbore: { diameter: 11, depth: 3.5 },
      });

      // 4. Central triangular stiffening rib on midplane Z = 22 (thickness 6 mm -> Z = 19..25), overlapping legs cleanly
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'polygon',
        points: [
          [4, 4],
          [28, 4],
          [4, 28],
        ],
        plane: { origin: [0, 0, 19], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      });
      const ribCtx = makeStudioCtx(doc, { bodies: [], faces: [], edges: [], sketches: [6] });
      doc = extrudeCommand.build!(ribCtx, { ...extrudeCommand.defaults!(ribCtx), h: 6, op: 'join' });
      return doc;
    },
    mutateUpstream: doc => ({
      ...doc,
      parameters: { ...doc.parameters, T: 10 },
    }),
    verifyVolumes: (v8, v10) => {
      assert.ok(v10 > v8 + 2500, `expected thicker 10mm L-bracket volume (${v10}) > 8mm volume (${v8}) + 2500`);
    },
  });
});

test('#4942 Part 2/10: Flanged Drive Shaft (stepped Revolve -> XZ Revolve Cut O-ring groove -> XZ Extrude Cut keyway -> 4x Circular Pattern flange holes -> end Chamfer + STEP AP214)', () => {
  verifyMechanicalPartAndStepRoundtrip({
    partName: 'Flanged_Drive_Shaft',
    buildInitial: () => {
      const base: StudioDoc = {
        ...emptyDoc(),
        parameters: { R_FLANGE: 32, T_FLANGE: 10, R_JOURNAL: 16, R_SHAFT: 12, L_TOTAL: 68 },
      };
      // 1. Stepped Revolve shaft on XZ around Sketch Y (world Z-axis)
      let doc = withNode(base, {
        kind: 'sketch',
        profile: 'loop',
        plane: XZ_PLANE,
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [{ parameter: 'R_FLANGE' }, 0] },
          { kind: 'line', start: [{ parameter: 'R_FLANGE' }, { parameter: 'T_FLANGE' }] },
          { kind: 'line', start: [{ parameter: 'R_JOURNAL' }, { parameter: 'T_FLANGE' }] },
          { kind: 'line', start: [{ parameter: 'R_JOURNAL' }, 30] },
          { kind: 'line', start: [{ parameter: 'R_SHAFT' }, 30] },
          { kind: 'line', start: [{ parameter: 'R_SHAFT' }, { parameter: 'L_TOTAL' }] },
          { kind: 'line', start: [0, { parameter: 'L_TOTAL' }] },
        ],
      });
      doc = withNode(doc, { kind: 'revolve', sketch: 0, axis: 'y', angle: 360 });

      // 2. Unattached XZ-plane sketch -> Revolve Cut O-ring groove on journal (r = 14..17, z = 18..21)
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'rectangle',
        min: [14, 18],
        max: [17, 21],
        plane: XZ_PLANE,
      });
      const grooveCtx = makeStudioCtx(doc, { bodies: [], faces: [], edges: [], sketches: [2] });
      doc = revolveCommand.build!(grooveCtx, { ...revolveCommand.defaults!(grooveCtx), op: 'cut' });

      // 3. Unattached XZ-plane sketch -> Symmetric Extrude Cut keyway slot on drive neck (x = 9.5..14, z = 38..60, width = 5 mm)
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'rectangle',
        min: [9.5, 38],
        max: [14, 60],
        plane: XZ_PLANE,
      });
      const keywayCtx = makeStudioCtx(doc, { bodies: [], faces: [], edges: [], sketches: [doc.nodes.length - 1] });
      doc = extrudeCommand.build!(keywayCtx, {
        ...extrudeCommand.defaults!(keywayCtx),
        direction: 'symmetric',
        h: 5,
        op: 'cut',
      });
      const shaftAfterKeyway: BodyRef = { node: doc.nodes.length - 1, side: 'solid' };

      // 4. Circular Pattern 4x bolt holes on flange at PCD R = 24 mm
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'circle',
        center: [24, 0],
        radius: 3.3,
        plane: { origin: [0, 0, -1], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      });
      const boltSkIdx = doc.nodes.length - 1;
      doc = withNode(doc, { kind: 'extrude', sketch: boltSkIdx, height: 14 });
      const singlePinRef: BodyRef = { node: doc.nodes.length - 1, side: 'solid' };
      doc = withNode(doc, {
        kind: 'circular-pattern',
        parent: singlePinRef,
        axis: 'z',
        angle: 90,
        count: 4,
        span: 360,
      });
      const fourPinsRef: BodyRef = { node: doc.nodes.length - 1, side: 'solid' };
      doc = withNode(doc, { kind: 'difference', parent: shaftAfterKeyway, tool: fourPinsRef });

      // 5. End Chamfer (1.5 mm) on top circular rim (z = L_TOTAL)
      const tipBody = evalBodies(doc, 'Shaft before chamfer')[0];
      const tipEdges = tipBody.mesh.edges
        .filter(e => Math.abs(e.a[2] - 68) < 0.2 && Math.abs(e.b[2] - 68) < 0.2 && Math.hypot(e.a[0], e.a[1]) > 8)
        .flatMap(e => (e.names[0] ? [e.names[0]] : []));
      const uniqueTipEdges = [...new Set(tipEdges)];
      assert.ok(uniqueTipEdges.length >= 1, 'expected shaft end circular rim edge(s)');
      doc = withNode(doc, {
        kind: 'chamfer',
        parent: { node: doc.nodes.length - 1, side: 'solid' },
        edges: uniqueTipEdges,
        distance: 1.5,
      });
      return doc;
    },
    mutateUpstream: doc => ({
      ...doc,
      parameters: { ...doc.parameters, R_FLANGE: 35 },
    }),
    verifyVolumes: (v32, v35) => {
      assert.ok(v35 > v32 + 5000, `expected larger R35 flange volume (${v35}) > R32 (${v32})`);
    },
  });
});

test('#4942 Part 3/10: Injection-Molded Sensor Enclosure (Box -> Draft 3° -> Fillet 4 corners R4 -> Shell 2mm open bottom -> internal Web ribs -> Mounting bosses + STEP AP214)', () => {
  verifyMechanicalPartAndStepRoundtrip({
    partName: 'Injection_Molded_Sensor_Enclosure',
    buildInitial: () => {
      const base: StudioDoc = {
        ...emptyDoc(),
        parameters: { W: 80, D: 56, H: 24, WALL: 2 },
      };
      // 1. Box 80 x 56 x 24
      let doc = withNode(base, {
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [{ parameter: 'W' }, { parameter: 'D' }],
      });
      doc = withNode(doc, { kind: 'extrude', sketch: 0, height: { parameter: 'H' } });

      // 2. Draft 3° on all 4 vertical side faces
      doc = withNode(doc, {
        kind: 'draft',
        parent: { node: 1, side: 'solid' },
        faces: ['n1.side0', 'n1.side1', 'n1.side2', 'n1.side3'],
        angle: 3,
        pull: 'z',
        neutral: 0,
      });

      // 3. Fillet 4 vertical corners R4
      const draftedBody = evalBodies(doc, 'Enclosure after draft')[0];
      const verticalCornerEdges = [...new Set(
        draftedBody.mesh.edges
          .filter(e => Math.abs(e.a[2] - e.b[2]) > 20)
          .map(e => e.names[0])
          .filter((n): n is string => Boolean(n)),
      )];
      assert.equal(verticalCornerEdges.length, 4, 'expected 4 vertical corner edges on drafted box');
      doc = withNode(doc, {
        kind: 'fillet',
        parent: { node: 2, side: 'solid' },
        edges: verticalCornerEdges,
        radius: 4,
      });

      // 4. Shell 2 mm (open bottom face n1.bottom)
      doc = withNode(doc, {
        kind: 'shell',
        parent: { node: 3, side: 'solid' },
        thickness: { parameter: 'WALL' },
        open: ['n1.bottom'],
      });

      // Find internal ceiling planar face (z ≈ H - WALL = 22, normal pointing -Z)
      const shelledBody = evalBodies(doc, 'Enclosure after shell')[0];
      const ceilingFace = shelledBody.mesh.faces.find(
        f => f.kind === 'plane' && f.normal[2] < -0.95 && Math.abs(f.centroid[2] - 22) < 1,
      );
      assert.ok(ceilingFace?.name, 'expected internal ceiling face on open-bottom shelled enclosure');

      // 5. Internal Web stiffening ribs on ceiling face
      doc = withNode(doc, {
        kind: 'web',
        parent: { node: 4, side: 'solid' },
        face: ceilingFace.name,
        pattern: 'cross',
        ribThickness: 1.6,
        height: 6,
        margin: 8,
      });

      // 6. Two internal PCB mounting hole bosses on ceiling face
      doc = withNode(doc, {
        kind: 'mounting-boss',
        parent: { node: 5, side: 'solid' },
        face: ceilingFace.name,
        center: [18, 16],
        outerDiameter: 8,
        height: 10,
        holeDiameter: 3.2,
        holeDepth: 8,
      });
      doc = withNode(doc, {
        kind: 'mounting-boss',
        parent: { node: 6, side: 'solid' },
        face: ceilingFace.name,
        center: [62, 40],
        outerDiameter: 8,
        height: 10,
        holeDiameter: 3.2,
        holeDepth: 8,
      });
      return doc;
    },
    mutateUpstream: doc => ({
      ...doc,
      parameters: { ...doc.parameters, H: 28 },
    }),
    verifyVolumes: (v24, v28) => {
      assert.ok(v28 > v24 + 1000, `expected taller H=28 enclosure volume (${v28}) > H=24 (${v24})`);
    },
  });
});

test('#4942 Part 4/10: Hydraulic Cross-Bore Manifold Block (Box -> 3 orthogonal intersecting bores at 90° cross & T-junctions -> port countersinks/chamfers + STEP AP214)', () => {
  verifyMechanicalPartAndStepRoundtrip({
    partName: 'Hydraulic_Cross_Bore_Manifold',
    buildInitial: () => {
      const base: StudioDoc = {
        ...emptyDoc(),
        parameters: { S: 56, R_MAIN: 7, R_BRANCH: 5 },
      };
      // 1. 56 x 56 x 56 manifold block
      let doc = withNode(base, {
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [{ parameter: 'S' }, { parameter: 'S' }],
      });
      doc = withNode(doc, { kind: 'extrude', sketch: 0, height: { parameter: 'S' } });

      // 2. Z-axis main through-bore at (28, 28) with port countersink (csk = 1.5 mm)
      doc = withNode(doc, {
        kind: 'hole',
        parent: { node: 1, side: 'solid' },
        axis: 'z',
        side: 'max',
        center: [28, 28],
        radius: { parameter: 'R_MAIN' },
        csk: 1.5,
      });

      // 3. X-axis orthogonal intersecting main through-bore at (28, 28) (equal-radius Steinmetz 90° cross-junction!)
      doc = withNode(doc, {
        kind: 'hole',
        parent: { node: 2, side: 'solid' },
        axis: 'x',
        side: 'max',
        center: [28, 28],
        radius: { parameter: 'R_MAIN' },
        csk: 1.5,
      });

      // 4. Y-axis blind T-junction port bore meeting the cross-junction center at (28, 28, 28)
      doc = withNode(doc, {
        kind: 'hole',
        parent: { node: 3, side: 'solid' },
        axis: 'y',
        side: 'min',
        center: [28, 28],
        radius: { parameter: 'R_BRANCH' },
        depth: 28,
        csk: 1.2,
      });

      // 5. Outer block vertical corner chamfers (3 mm)
      doc = withNode(doc, {
        kind: 'chamfer',
        parent: { node: 4, side: 'solid' },
        edges: ['n1.side0|n1.side1', 'n1.side1|n1.side2', 'n1.side2|n1.side3', 'n1.side0|n1.side3'],
        distance: 3,
      });
      return doc;
    },
    mutateUpstream: doc => ({
      ...doc,
      parameters: { ...doc.parameters, R_MAIN: 8.5 },
    }),
    verifyVolumes: (v7, v85) => {
      assert.ok(v85 < v7 - 4000, `expected larger main bore R=8.5 volume (${v85}) < R=7 (${v7})`);
    },
  });
});

test('#4942 Part 5/10: Square-to-Round Transition Duct (rounded-square XY to Circle on Offset Plane +40mm Loft -> end flanges Extrude Join -> concentric through-bore Cut + STEP AP214)', () => {
  verifyMechanicalPartAndStepRoundtrip({
    partName: 'Square_To_Round_Transition_Duct',
    buildInitial: () => {
      const base: StudioDoc = {
        ...emptyDoc(),
        parameters: { BORE_R: 13 },
      };
      // 1. Offset Plane +40 mm above XY
      const opCmd = commandById('offset-plane')!;
      const opCtx = makeStudioCtx(base);
      let doc = opCmd.build!(opCtx, { ...opCmd.defaults!(opCtx), source: 'datum:xy', offset: 40 });
      const topPlaneIdx = 0;

      // 2. Rounded-corner square outer section (44 x 44, R6 corners) on XY (Z = 0)
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [-16, -22] },
          { kind: 'arc', start: [16, -22], center: [16, -16], direction: 'ccw' },
          { kind: 'line', start: [22, -16] },
          { kind: 'arc', start: [22, 16], center: [16, 16], direction: 'ccw' },
          { kind: 'line', start: [16, 22] },
          { kind: 'arc', start: [-16, 22], center: [-16, 16], direction: 'ccw' },
          { kind: 'line', start: [-22, 16] },
          { kind: 'arc', start: [-22, -16], center: [-16, -16], direction: 'ccw' },
        ],
      });
      const botSkIdx = doc.nodes.length - 1;

      // 3. Circular outer section (R = 17) on Offset Plane +40 mm (planeRef)
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: 17,
        planeRef: topPlaneIdx,
      });
      const topSkIdx = doc.nodes.length - 1;

      // 4. Loft outer transition body via Studio loftCommand
      const loftCmd = commandById('loft')!;
      const loftCtx = makeStudioCtx(doc, { bodies: [], faces: [], edges: [], sketches: [botSkIdx, topSkIdx] });
      doc = loftCmd.build!(loftCtx, loftCmd.defaults!(loftCtx));

      // 5. Bottom square flange (58 x 58, Z = -6..0) Extrude Join
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'rectangle',
        min: [-29, -29],
        max: [29, 29],
        plane: { origin: [0, 0, -6], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      });
      const botFlangeCtx = makeStudioCtx(doc, { bodies: [], faces: [], edges: [], sketches: [doc.nodes.length - 1] });
      doc = extrudeCommand.build!(botFlangeCtx, { ...extrudeCommand.defaults!(botFlangeCtx), h: 6, op: 'join' });

      // 6. Top circular flange (R = 25, on top Offset Plane +40 mm, h = 6) Extrude Join
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: 25,
        planeRef: topPlaneIdx,
      });
      const topFlangeCtx = makeStudioCtx(doc, { bodies: [], faces: [], edges: [], sketches: [doc.nodes.length - 1] });
      doc = extrudeCommand.build!(topFlangeCtx, { ...extrudeCommand.defaults!(topFlangeCtx), h: 6, op: 'join' });

      // 7. Concentric flow through-bore Extrude Cut (R = BORE_R, Through all from bottom flange Z = -6)
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: { parameter: 'BORE_R' },
        plane: { origin: [0, 0, -6], normal: [0, 0, -1], xAxis: [1, 0, 0] },
      });
      const boreCtx = makeStudioCtx(doc, { bodies: [], faces: [], edges: [], sketches: [doc.nodes.length - 1] });
      doc = extrudeCommand.build!(boreCtx, { ...extrudeCommand.defaults!(boreCtx), op: 'cut', depth: 'through' });
      return doc;
    },
    mutateUpstream: doc => ({
      ...doc,
      parameters: { ...doc.parameters, BORE_R: 11 },
    }),
    verifyVolumes: (v13, v11) => {
      assert.ok(v11 > v13 + 6000, `expected thicker-walled R=11 bore duct volume (${v11}) > R=13 (${v13})`);
    },
  });
});

test('#4942 Part 6/10: 90° Swept Pipe Elbow with Flanges (hollow 90° Pipe -> 2 end flange plates Union -> bolt circle holes + STEP AP214)', () => {
  verifyMechanicalPartAndStepRoundtrip({
    partName: 'Swept_Pipe_Elbow_With_Flanges',
    buildInitial: () => {
      const base: StudioDoc = {
        ...emptyDoc(),
        parameters: { FLANGE_R: 28 },
      };
      // 1. Hollow 90° Pipe: outer circle R=14 at origin on XY, wall=3 (ID R=11), run1=12 (+Z), bend=30 toward +X (90°), run2=12 (+X)
      // End of pipe: run1 goes Z=0..12; 90° bend of R=30 toward +X moves center from (0,0,12) to (30,0,42); run2 goes X=30..42 at Z=42!
      let doc = withNode(base, {
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: 14,
      });
      const pipeCtx = makeStudioCtx(doc, { bodies: [], faces: [], edges: [], sketches: [0] });
      doc = pipeCommand.build!(pipeCtx, {
        h: 12,
        h2: 12,
        bend: 30,
        bendAngle: 90,
        toward: 'x',
        wall: 3,
      });
      const pipeRef: BodyRef = { node: doc.nodes.length - 1, side: 'solid' };

      // 2. Inlet annular flange at Z = [0..6] (outer R = FLANGE_R, inner hole R = 11)
      const holeCircle11: LoopSegment[] = [{ kind: 'arc', start: [11, 0], center: [0, 0], direction: 'ccw' }];
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: { parameter: 'FLANGE_R' },
        holes: [holeCircle11],
      });
      doc = withNode(doc, { kind: 'extrude', sketch: doc.nodes.length - 1, height: 6 });
      const inletFlangeRef: BodyRef = { node: doc.nodes.length - 1, side: 'solid' };
      doc = withNode(doc, { kind: 'union', left: pipeRef, right: inletFlangeRef });
      const withInletRef: BodyRef = { node: doc.nodes.length - 1, side: 'solid' };

      // 3. Outlet annular flange at X = [36..42], centered at (Y=0, Z=42) on YZ plane
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'circle',
        center: [0, 42],
        radius: { parameter: 'FLANGE_R' },
        holes: [[{ kind: 'arc', start: [11, 42], center: [0, 42], direction: 'ccw' }]],
        plane: { origin: [36, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
      });
      doc = withNode(doc, { kind: 'extrude', sketch: doc.nodes.length - 1, height: 6 });
      const outletFlangeRef: BodyRef = { node: doc.nodes.length - 1, side: 'solid' };
      doc = withNode(doc, { kind: 'union', left: withInletRef, right: outletFlangeRef });

      // 4. 4x bolt circle holes on inlet flange (PCD R = 21) AND 4x bolt circle holes on outlet flange (PCD R = 21 around (Y=0, Z=42))
      for (const [bx, by] of [[21, 0], [-21, 0], [0, 21], [0, -21]] as const) {
        doc = withNode(doc, {
          kind: 'hole',
          parent: { node: doc.nodes.length - 1, side: 'solid' },
          axis: 'z',
          side: 'min',
          center: [bx, by],
          radius: 2.75,
          depth: 8,
        });
      }
      for (const [by, bz] of [[21, 42], [-21, 42], [0, 63], [0, 21]] as const) {
        doc = withNode(doc, {
          kind: 'hole',
          parent: { node: doc.nodes.length - 1, side: 'solid' },
          axis: 'x',
          side: 'max',
          center: [by, bz],
          radius: 2.75,
          depth: 8,
        });
      }
      return doc;
    },
    mutateUpstream: doc => ({
      ...doc,
      parameters: { ...doc.parameters, FLANGE_R: 31 },
    }),
    verifyVolumes: (v28, v31) => {
      assert.ok(v31 > v28 + 3000, `expected larger R31 flanges volume (${v31}) > R28 (${v28})`);
    },
  });
});

test('#4942 Part 7/10: Slotted Half-Moon Cam Plate (analytic 2-vertex bulge + Circle/Polygon lobe + Slot cutout -> Extrude -> Fillet -> Mirror across YZ -> upstream edit rebuild + STEP AP214)', () => {
  // First verify Rule #2 invariant: 2-vertex closed curved half-moon polygon extrudes as an exact analytic half-cylinder!
  const halfMoonProfile = profileOf([
    { kind: 'polygon', closed: true, points: [[0, -16], [0, 16]], bulges: [1, 0] },
  ]);
  assert.ok('node' in halfMoonProfile, '2-vertex closed curved half-moon must produce a valid closed SketchNode');
  const hmDoc = withNode(withNode(emptyDoc(), halfMoonProfile.node), { kind: 'extrude', sketch: 0, height: 8 });
  const hmBodies = evalBodies(hmDoc, '2-vertex analytic half-moon');
  assert.ok(Math.abs(hmBodies[0].volume! - 0.5 * Math.PI * 256 * 8) < 1);

  verifyMechanicalPartAndStepRoundtrip({
    partName: 'Slotted_Half_Moon_Cam_Plate',
    buildInitial: () => {
      const base: StudioDoc = {
        ...emptyDoc(),
        parameters: { THICK: 10 },
      };
      // Half-cam on X >= 0 (flush along X = 0 so Mirror across YZ fuses into symmetric dual-lobe cam!):
      // Outer loop has straight spine along X = 0 (Y = -20..20), top/bottom straight shoulders to X = 26,
      // angled cam lobe nose out to X = 38, and interior analytic Slot cutout at X = 18, Y = [-8..8], R = 3.5!
      const slotHole = profileOf([
        {
          kind: 'polygon',
          closed: true,
          points: [
            [0, -20],
            [24, -20],
            [38, -8],
            [38, 8],
            [24, 20],
            [0, 20],
          ],
          bulges: [0, 0, Math.tan(Math.PI / 8), 0, 0, 0], // analytic curved cam nose!
        },
        { kind: 'slot', a: [16, -7], b: [16, 7], r: 3.5 },
      ]);
      assert.ok('node' in slotHole);

      let doc = withNode(base, slotHole.node);
      doc = withNode(doc, { kind: 'extrude', sketch: 0, height: { parameter: 'THICK' } });

      // Fillet the two vertical cam shoulder edges at (24, -20) and (24, +20)
      const camHalf = evalBodies(doc, 'Cam half-plate')[0];
      const shoulderEdges = [...new Set(
        camHalf.mesh.edges
          .filter(
            e =>
              e.straight
              && Math.abs(e.a[2] - e.b[2]) > 8
              && Math.abs(e.a[0] - 24) < 0.3
              && Math.abs(Math.abs(e.a[1]) - 20) < 0.3,
          )
          .map(e => e.names[0])
          .filter((n): n is string => Boolean(n)),
      )];
      assert.equal(shoulderEdges.length, 2, 'expected 2 cam shoulder vertical edges');
      doc = withNode(doc, {
        kind: 'fillet',
        parent: { node: 1, side: 'solid' },
        edges: shoulderEdges,
        radius: 4,
      });

      // Mirror across YZ (keep: true -> fuses across X=0 plane into symmetric dual-lobe cam with 2 slots!)
      doc = withNode(doc, {
        kind: 'mirror',
        parent: { node: 2, side: 'solid' },
        plane: 'yz',
        keep: true,
      });
      return doc;
    },
    mutateUpstream: doc => ({
      ...doc,
      parameters: { ...doc.parameters, THICK: 14 },
    }),
    verifyVolumes: (v10, v14) => {
      assert.ok(Math.abs(v14 / v10 - 1.4) < 1e-3, `expected proportional thickness scaling 1.4x, got ${v14 / v10}`);
    },
  });
});

test('#4942 Part 8/10: Heat Sink Fin Array (Base plate -> Thin Extrude fin -> Linear Pattern 6x fins -> central sensor pocket Extrude Cut -> 4x corner mounting holes + STEP AP214)', () => {
  verifyMechanicalPartAndStepRoundtrip({
    partName: 'Heat_Sink_Fin_Array',
    buildInitial: () => {
      const base: StudioDoc = {
        ...emptyDoc(),
        parameters: { FIN_H: 22 },
      };
      // 1. Base plate 70 x 48 x 6
      let doc = withNode(base, {
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [70, 48],
      });
      doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 6 });
      const baseRef: BodyRef = { node: 1, side: 'solid' };

      // 2. Open line fin centerline at X = 7.5, Y = [3..45], Z = 6 -> Thin Extrude symmetric 2.2 mm thick, height = FIN_H (embed 1mm into base Z=5..5+FIN_H for solid boolean union)
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'polygon',
        closed: false,
        points: [[7.5, 3], [7.5, 45]],
        plane: { origin: [0, 0, 5], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      });
      doc = withNode(doc, {
        kind: 'thin-extrude',
        sketch: 2,
        wallThickness: 2.2,
        wallSide: 'symmetric',
        endCap: 'square',
        extent: 'blind',
        height: { parameter: 'FIN_H' },
      });
      const singleFinRef: BodyRef = { node: 3, side: 'solid' };

      // 3. Linear Pattern 6x fins along X (spacing = 11 mm -> X = 7.5, 18.5, 29.5, 40.5, 51.5, 62.5)
      doc = withNode(doc, {
        kind: 'linear-pattern',
        parent: singleFinRef,
        axis: 'x',
        spacing: 11,
        count: 6,
      });
      const finArrayRef: BodyRef = { node: 4, side: 'solid' };
      doc = withNode(doc, { kind: 'union', left: baseRef, right: finArrayRef });

      // 4. Central sensor die pocket on bottom face Z = 0 (22 x 20 x 2.2 mm cut upward into base)
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'rectangle',
        min: [24, 14],
        max: [46, 34],
      });
      const pocketCtx = makeStudioCtx(doc, { bodies: [], faces: [], edges: [], sketches: [doc.nodes.length - 1] });
      doc = extrudeCommand.build!(pocketCtx, { ...extrudeCommand.defaults!(pocketCtx), h: 2.2, op: 'cut' });

      // 5. 4x corner M3.5 mounting holes
      for (const [hx, hy] of [[13, 7], [57, 7], [13, 41], [57, 41]] as const) {
        doc = withNode(doc, {
          kind: 'hole',
          parent: { node: doc.nodes.length - 1, side: 'solid' },
          axis: 'z',
          side: 'max',
          center: [hx, hy],
          radius: 1.75,
        });
      }
      return doc;
    },
    mutateUpstream: doc => ({
      ...doc,
      parameters: { ...doc.parameters, FIN_H: 28 },
    }),
    verifyVolumes: (v22, v28) => {
      // 6 fins * 2.2 mm thick * (42 + 2.2 square end-cap extension) mm long * 6 mm delta-H = 3500.64 mm³
      assert.ok(Math.abs((v28 - v22) - 6 * 2.2 * 44.2 * 6) < 5, `got fin delta ${v28 - v22}`);
    },
  });
});

test('#4942 Part 9/10: Clevis Fork Yoke (Base block -> U-slot Extrude Cut from side plane -> coaxial cross-pin Hole through both tines -> outer tine Chamfer -> boss shank Extrude Join + STEP AP214)', () => {
  verifyMechanicalPartAndStepRoundtrip({
    partName: 'Clevis_Fork_Yoke',
    buildInitial: () => {
      const base: StudioDoc = {
        ...emptyDoc(),
        parameters: { SHANK_L: 20 },
      };
      // 1. Yoke head block X=[-18..18], Y=[-14..14], Z=[0..46]
      let doc = withNode(base, {
        kind: 'sketch',
        profile: 'rectangle',
        min: [-18, -14],
        max: [18, 14],
      });
      doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 46 });

      // 2. Rounded-bottom U-slot on XZ midplane (X=[-8..8], semicircular bottom centered at (0, 20) R=8, open past top Z=50)
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'loop',
        plane: XZ_PLANE,
        segments: [
          { kind: 'line', start: [-8, 50] },
          { kind: 'line', start: [-8, 20] },
          { kind: 'arc', start: [8, 20], center: [0, 20], direction: 'ccw' },
          { kind: 'line', start: [8, 50] },
        ],
      });
      // Fix segment start chain: (-8,50) --line--> (-8,20) --arc(ccw around (0,20))--> (8,20) --line--> (8,50) --line--> (-8,50)
      doc = {
        ...doc,
        nodes: [
          doc.nodes[0],
          doc.nodes[1],
          {
            id: 'n2',
            kind: 'sketch',
            profile: 'loop',
            plane: XZ_PLANE,
            segments: [
              { kind: 'line', start: [-8, 50] },
              { kind: 'arc', start: [-8, 20], center: [0, 20], direction: 'ccw' },
              { kind: 'line', start: [8, 20] },
              { kind: 'line', start: [8, 50] },
            ],
          },
        ],
      };
      const slotCtx = makeStudioCtx(doc, { bodies: [], faces: [], edges: [], sketches: [2] });
      doc = extrudeCommand.build!(slotCtx, { ...extrudeCommand.defaults!(slotCtx), op: 'cut', depth: 'through' });

      // 3. Coaxial cross-pin through-hole (Ø10, R=5) along X-axis at (Y=0, Z=33) piercing BOTH fork tines!
      doc = withNode(doc, {
        kind: 'hole',
        parent: { node: doc.nodes.length - 1, side: 'solid' },
        axis: 'x',
        side: 'max',
        center: [0, 33],
        radius: 5,
      });

      // 4. Outer tine top edges Chamfer (4 mm at X = -18 and X = +18, Z = 46)
      const forked = evalBodies(doc, 'Clevis after cross-pin hole')[0];
      const outerTopEdges = [...new Set(
        forked.mesh.edges
          .filter(
            e =>
              e.straight
              && Math.abs(e.a[2] - 46) < 0.2
              && Math.abs(e.b[2] - 46) < 0.2
              && Math.abs(Math.abs(e.a[0]) - 18) < 0.2
              && Math.abs(Math.abs(e.b[0]) - 18) < 0.2,
          )
          .map(e => e.names[0])
          .filter((n): n is string => Boolean(n)),
      )];
      assert.equal(outerTopEdges.length, 2, 'expected 2 outer tine top edges');
      doc = withNode(doc, {
        kind: 'chamfer',
        parent: { node: doc.nodes.length - 1, side: 'solid' },
        edges: outerTopEdges,
        distance: 4,
      });

      // 5. Cylindrical boss shank Extrude Join downward from Z = 0 (Ø20, length = SHANK_L)
      const clevisRef: BodyRef = { node: doc.nodes.length - 1, side: 'solid' };
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: 10,
        plane: { origin: [0, 0, 0], normal: [0, 0, -1], xAxis: [1, 0, 0] },
      });
      doc = withNode(doc, { kind: 'extrude', sketch: doc.nodes.length - 1, height: { parameter: 'SHANK_L' } });
      const shankRef: BodyRef = { node: doc.nodes.length - 1, side: 'solid' };
      doc = withNode(doc, { kind: 'union', left: clevisRef, right: shankRef });
      return doc;
    },
    mutateUpstream: doc => ({
      ...doc,
      parameters: { ...doc.parameters, SHANK_L: 28 },
    }),
    verifyVolumes: (v20, v28) => {
      assert.ok(Math.abs((v28 - v20) - Math.PI * 100 * 8) < 5);
    },
  });
});

test('#4942 Part 10/10: Surface-to-Solid Hybrid Cover (Cylinder -> Offset Surface +3mm on seam-split cylindrical wall -> Thicken -> sight window Extrude Cut -> Fillet + STEP AP214)', () => {
  verifyMechanicalPartAndStepRoundtrip({
    partName: 'Surface_To_Solid_Hybrid_Cover',
    buildInitial: () => {
      const base: StudioDoc = {
        ...emptyDoc(),
        parameters: { OFFSET_D: 3 },
      };
      // 1. Core Cylinder R=22, Z=[0..44] (native cylinder has 2 seam-split 180° cylindrical wall faces)
      let doc = withNode(base, {
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: 22,
      });
      doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 44 });

      const cylBreps = partBreps(doc);
      const halfCylFace = cylBreps[0]?.brep.faces.find(f => f.name && !f.name.endsWith('.top') && !f.name.endsWith('.bottom'));
      assert.ok(halfCylFace?.name, 'expected seam-split 180° cylindrical half-wall');

      // 2. Offset Surface (+3 mm -> R = 25 mm 180° cylindrical open sheet)
      doc = withNode(doc, {
        kind: 'offset-surface',
        version: 1,
        parent: { node: 1, side: 'solid' },
        faces: [halfCylFace.name],
        distance: { parameter: 'OFFSET_D' },
      });

      // 3. Thicken open curved sheet by 4 mm outward (R = 25..29 mm half-cylinder curved shield solid!)
      const withSheetBodies = evalBodies(doc, 'Offset cylindrical sheet');
      const sheetIdx = withSheetBodies.findIndex(b => b.topology?.kind === 'sheet');
      assert.ok(sheetIdx >= 0, 'expected open sheet body');
      const thickenCmd = commandById('thicken')!;
      const thickenCtx = makeStudioCtx(doc, { bodies: [sheetIdx], faces: [], edges: [], sketches: [] });
      doc = thickenCmd.build!(thickenCtx, { ...thickenCmd.defaults!(thickenCtx), thickness: 4, side: 'normal' });
      const shieldSolidRef: BodyRef = { node: doc.nodes.length - 1, side: 'solid' };

      // 4. Sight window rectangular Extrude Cut piercing through the +Y curved shield wall (X=[-9..9], Z=[14..30], Y=[10..40])
      doc = withNode(doc, {
        kind: 'sketch',
        profile: 'rectangle',
        min: [-9, 14],
        max: [9, 30],
        plane: { origin: [0, 10, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] },
      });
      doc = withNode(doc, { kind: 'extrude', sketch: doc.nodes.length - 1, height: 30 });
      const windowToolRef: BodyRef = { node: doc.nodes.length - 1, side: 'solid' };
      doc = withNode(doc, { kind: 'difference', parent: shieldSolidRef, tool: windowToolRef });

      // 5. Fillet vertical axial edge of the thickened curved shield (R1.2)
      const shieldBodies = evalBodies(doc, 'Shield after sight window');
      const shieldBody = shieldBodies[shieldBodies.length - 1];
      const verticalShieldEdges = [...new Set(
        shieldBody.mesh.edges
          .filter(e => e.straight && Math.abs(e.a[2] - e.b[2]) > 40 && Math.abs(e.a[1]) < 2)
          .map(e => e.names[0])
          .filter((n): n is string => Boolean(n)),
      )];
      assert.ok(verticalShieldEdges.length >= 1, 'expected straight vertical axial edges on curved shield');
      doc = withNode(doc, {
        kind: 'fillet',
        parent: { node: doc.nodes.length - 1, side: 'solid' },
        edges: [verticalShieldEdges[0]],
        radius: 1.2,
      });
      return doc;
    },
    mutateUpstream: doc => ({
      ...doc,
      parameters: { ...doc.parameters, OFFSET_D: 5 },
    }),
    verifyVolumes: (v3, v5) => {
      // 90° quadrant cylindrical wall thickened 4 mm: ΔV ≈ 0.25 * π * ((31² - 27²) - (29² - 25²)) * 44 ≈ +550 mm³
      assert.ok(v5 > v3 + 500 && v5 < v3 + 600, `expected larger R=27..31 shield volume (${v5}) > R=25..29 (${v3}) by ~550 mm³`);
    },
  });
});

test('#4942 summary: all 10 real mechanical parts logged watertight B-Rep & STEP AP214 roundtrip metrics', () => {
  assert.equal(BENCHMARK_METRICS.length, 10, 'all 10 mechanical parts must pass and record metrics');
  for (const m of BENCHMARK_METRICS) {
    assert.ok(m.stepRelDeltaPct < 1.0, `${m.partName} STEP delta ${m.stepRelDeltaPct}% must be < 1%`);
    console.log(
      `[4942-E2E] ${m.partName.padEnd(36)} | build=${m.buildMs.toFixed(1)}ms | rebuild=${m.rebuildMs.toFixed(1)}ms | step=${m.stepRoundtripMs.toFixed(1)}ms | vol=${m.rebuiltVolumeMM3.toFixed(2)}mm³ | stepDelta=${m.stepRelDeltaPct.toFixed(5)}% | F=${m.faceCount} E=${m.edgeCount}`,
    );
  }
});
