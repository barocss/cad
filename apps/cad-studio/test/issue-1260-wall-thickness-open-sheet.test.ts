import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import {
  decodeStudioFile,
  emptyDoc,
  encodeStudioFile,
  readStudioDoc,
  readStudioFileWithCache,
  rectanglePart,
  withNode,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import { evaluateDoc, type BodyResult } from '@barocss/cad-model/engine';
import { commands, refOf } from '@barocss/cad-model/app';
import { isKnownNonSolidSheet, refinedWallThickness } from '../src/viewport/thicknessAnalysis';
import { mapsOf, thicknessAvailability, thicknessMap } from '../src/viewport/scalarMaps';
import { GpuRenderer } from '../src/viewport/gpuRenderer';
import { OrbitCamera } from '../src/viewport/camera';
import { MapLegend, ThicknessUnavailableLegend } from '../src/ui/MapLegend';
import { ViewDisplayControls } from '../src/ui/ViewDisplayControls';

function evaluateBodies(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, JSON.stringify(!res.ok && res.error));
  return res.bodies;
}

function buildSubdBoxCage(w: number, d: number, h: number, n: number, center: [number, number, number]) {
  const cmd = commands.find(c => c.id === 'subd-box')!;
  const built = cmd.build!(
    { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } },
    { w, d, h, n, x: center[0], y: center[1], z: center[2] },
  );
  const node = built.nodes[0];
  assert.equal(node.kind, 'subd');
  return node.cage;
}

function openSubdBoxSheetDoc(center: [number, number, number] = [0, 0, 0]): StudioDoc {
  const cage = buildSubdBoxCage(30, 20, 16, 2, center);
  return withNode(emptyDoc(), {
    kind: 'subd',
    name: 'Open SubD sheet',
    cage: { ...cage, faces: cage.faces.slice(1) },
  });
}

function openSubdQuadSheetDoc(): StudioDoc {
  return withNode(emptyDoc(), {
    kind: 'subd',
    name: 'Flat SubD quad',
    cage: {
      positions: [0, 0, 0, 30, 0, 0, 30, 20, 0, 0, 20, 0],
      faces: [[0, 1, 2, 3]],
    },
  });
}

function mixedSheetAndPlateDoc(): StudioDoc {
  const cage = buildSubdBoxCage(30, 20, 16, 2, [-25, 0, 0]);
  let doc = withNode(emptyDoc(), {
    kind: 'subd',
    name: 'Open SubD sheet',
    cage: { ...cage, faces: cage.faces.slice(1) },
  });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [10, -20], max: [70, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 1, height: 2 });
  return doc;
}

function hollowSolidDoc(openFaces: string[] = []): StudioDoc {
  const base = rectanglePart(40, 30, 20);
  const [box] = evaluateBodies(base);
  return withNode(base, {
    kind: 'shell',
    parent: refOf(box),
    thickness: 2,
    open: openFaces,
  } as never);
}

async function reopenNativeDoc(doc: StudioDoc): Promise<StudioDoc> {
  const bytes = encodeStudioFile(doc);
  const { text } = await decodeStudioFile(bytes);
  const read = readStudioDoc(text);
  assert.ok('doc' in read, 'error' in read ? read.error : '');
  return read.doc;
}

function makeFakeViewerWithRaycast(hitByMesh: Map<unknown, { scalar?: number }>) {
  const makeGeometry = () => ({
    data: {},
    setColors() {},
    fillColors() {},
    setUVs() {},
    setScalars(v: unknown) { (this as { field?: unknown }).field = v; },
    dispose() {},
  });
  class Mesh {
    material: Record<string, unknown> = {};
    outline: unknown = null;
    visible = true;
    pickable = true;
    clipped = true;
    cap = false;
    capColor: unknown = null;
    capHatch: unknown = null;
    pickTransparent = false;
    colorMap: unknown = null;
    transform: ArrayLike<number> = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    constructor(readonly geometry: ReturnType<typeof makeGeometry>, readonly name?: string) {}
    get bounds() { return null; }
    remove() {}
  }
  const meshes: Mesh[] = [];
  let raycastTarget: Mesh | null = null;
  const viewer = {
    add(input: ReturnType<typeof makeGeometry> | { topology?: string }, o: { name?: string; material?: Record<string, unknown> } = {}) {
      const m = new Mesh('setScalars' in input ? input : makeGeometry(), o.name);
      m.material = { ...o.material };
      meshes.push(m);
      return m;
    },
    createGeometry: () => makeGeometry(),
    requestRender() {},
    setBackground() {},
    grid: {},
    dispose() {},
    get meshList() { return meshes; },
    clipPlane: null,
    clipPlanes: null,
    clipCutout: false,
    camera: {},
    setCamera() {},
    raycast() {
      if (!raycastTarget) return null;
      const hit = hitByMesh.get(raycastTarget);
      return { mesh: raycastTarget, ...(hit ?? {}) };
    },
  };
  return {
    viewer,
    meshes,
    setRaycastTarget(m: Mesh | null) { raycastTarget = m; },
  };
}

test('Issue #1260: open curved SubD box-minus-one-face sheet has 0 finite wall samples, no nominal, and unavailable thicknessMap before and after native reopen', async () => {
  const doc = openSubdBoxSheetDoc([0, 0, 0]);
  const reopenedDoc = await reopenNativeDoc(doc);

  for (const [label, candidate] of [['initial', doc], ['reopened', reopenedDoc]] as const) {
    const bodies = evaluateBodies(candidate);
    assert.equal(bodies.length, 1, label);
    const body = bodies[0];
    assert.equal(body.topology?.kind, 'sheet', label);
    assert.equal(body.topology?.openShells, 1, label);
    assert.equal(body.topology?.boundaryEdges, 8, label);
    assert.equal(body.volume, null, label);
    assert.equal(isKnownNonSolidSheet(body), true, label);

    const field = refinedWallThickness(body);
    const finiteCount = Array.from(field.values).filter(Number.isFinite).length;
    assert.equal(finiteCount, 0, `${label}: open sheet must report 0 finite thickness samples`);
    assert.equal(field.nominal, null, `${label}: open sheet must have null nominal`);
    assert.equal(field.thick95, null, `${label}: open sheet must have null thick95`);
    assert.equal(field.mesh, null, `${label}: open sheet must not build refined analysis mesh`);

    assert.equal(thicknessMap(candidate, body), null, `${label}: thicknessMap must be unavailable (null)`);
    assert.deepEqual(mapsOf('thickness', candidate, bodies), [], `${label}: mapsOf('thickness') must emit no wall map for open sheet`);
    const availability = thicknessAvailability(bodies, []);
    assert.match(availability.unavailableReason ?? '', /unavailable/i, label);
    assert.doesNotMatch(availability.unavailableReason ?? '', /\d|mm/i, `${label}: unavailable message must not invent physical mm values`);
  }
});

test('Issue #1260: open planar SubD quad sheet has 0 finite samples and never invents a 1 mm fallback before or after native reopen', async () => {
  const doc = openSubdQuadSheetDoc();
  const reopenedDoc = await reopenNativeDoc(doc);

  for (const [label, candidate] of [['initial', doc], ['reopened', reopenedDoc]] as const) {
    const bodies = evaluateBodies(candidate);
    assert.equal(bodies.length, 1, label);
    const body = bodies[0];
    assert.equal(body.topology?.kind, 'sheet', label);
    assert.equal(body.topology?.openShells, 1, label);
    assert.equal(body.topology?.boundaryEdges, 4, label);

    const field = refinedWallThickness(body);
    assert.equal(Array.from(field.values).filter(Number.isFinite).length, 0, label);
    assert.equal(field.nominal, null, label);
    assert.equal(thicknessMap(candidate, body), null, `${label}: must not invent 1 mm fallback`);
    assert.deepEqual(mapsOf('thickness', candidate, bodies), [], label);
  }
});

test('Issue #1260: mixed scene (open SubD sheet + closed 60x40x2 mm plate) measures only the solid at ~2 mm before and after native reopen', async () => {
  const doc = mixedSheetAndPlateDoc();
  const reopenedDoc = await reopenNativeDoc(doc);

  for (const [label, candidate] of [['initial', doc], ['reopened', reopenedDoc]] as const) {
    const bodies = evaluateBodies(candidate);
    assert.equal(bodies.length, 2, label);
    const [sheet, plate] = bodies;
    assert.equal(sheet.topology?.kind, 'sheet', label);
    assert.equal(plate.topology?.kind, 'solid', label);

    assert.equal(thicknessMap(candidate, sheet), null, `${label}: sheet stays unavailable`);

    const maps = mapsOf('thickness', candidate, bodies);
    assert.equal(maps.length, 1, `${label}: only the measurable solid emits a thickness map`);
    const plateMap = maps[0];
    assert.equal(plateMap.body, plate.key, label);
    const nominal = plateMap.thresholds.find(t => t.label === 'nominal')?.value ?? NaN;
    assert.ok(Math.abs(nominal - 2) < 0.05, `${label}: expected ~2 mm nominal on solid plate, got ${nominal}`);
    const finiteSamples = Array.from(plateMap.values).filter(Number.isFinite);
    assert.equal(finiteSamples.length, plateMap.values.length, `${label}: solid plate samples remain finite`);
    assert.ok(finiteSamples.filter(v => Math.abs(v - 2) < 0.05).length / finiteSamples.length > 0.9, label);

    const availability = thicknessAvailability(bodies, maps);
    assert.equal(availability.unavailableReason, null, label);
    assert.equal(availability.note, '1 surface unmeasured', label);
  }
});

test('Issue #1260: hollow solid control retains accurate wall thickness readings before and after native reopen', async () => {
  for (const openFaces of [[], ['n1.top']] as string[][]) {
    const doc = hollowSolidDoc(openFaces);
    const reopenedDoc = await reopenNativeDoc(doc);
    for (const [label, candidate] of [['initial', doc], ['reopened', reopenedDoc]] as const) {
      const bodies = evaluateBodies(candidate);
      assert.equal(bodies.length, 1);
      const body = bodies[0];
      assert.equal(body.topology?.kind, 'solid', label);
      assert.equal(isKnownNonSolidSheet(body), false, label);

      const maps = mapsOf('thickness', candidate, bodies);
      assert.equal(maps.length, 1, label);
      const nominal = maps[0].thresholds.find(t => t.label === 'nominal')?.value ?? NaN;
      assert.ok(Math.abs(nominal - 2) < 0.15, `${label}: hollow solid nominal ${nominal} should stay ~2 mm`);
      const finiteCount = Array.from(maps[0].values).filter(Number.isFinite).length;
      assert.equal(finiteCount, maps[0].values.length, label);
    }
  }
});

test('Issue #1260: missing or unknown topology metadata is NOT inferred as an open surface (legacy meshes preserved)', () => {
  const plateDoc = rectanglePart(40, 30, 2);
  const [solidBody] = evaluateBodies(plateDoc);

  const legacyNoTopo: BodyResult = { ...solidBody, topology: undefined };
  const unknownTopo: BodyResult = {
    ...solidBody,
    topology: { kind: 'unknown', openShells: null, boundaryEdges: null },
  };
  const closedSheet: BodyResult = {
    ...solidBody,
    topology: { kind: 'sheet', bodyCount: 1, openShells: 0, boundaryEdges: 0 },
  };

  assert.equal(isKnownNonSolidSheet(legacyNoTopo), false);
  assert.equal(isKnownNonSolidSheet(unknownTopo), false);
  assert.equal(isKnownNonSolidSheet(closedSheet), true);

  for (const legacy of [legacyNoTopo, unknownTopo]) {
    const map = thicknessMap(plateDoc, legacy);
    assert.ok(map, 'legacy/unknown topology solid mesh retains wall thickness measurement');
    const nominal = map.thresholds.find(t => t.label === 'nominal')?.value ?? NaN;
    assert.ok(Math.abs(nominal - 2) < 0.05, `expected ~2 mm, got ${nominal}`);
  }
  assert.equal(thicknessMap(plateDoc, closedSheet), null);

  // Also ensure a zero-sample planar mesh without topology still returns null instead of inventing 1 mm.
  const quadBody = evaluateBodies(openSubdQuadSheetDoc())[0];
  const untaggedQuad: BodyResult = { ...quadBody, topology: undefined };
  assert.equal(isKnownNonSolidSheet(untaggedQuad), false);
  assert.equal(thicknessMap(emptyDoc(), untaggedQuad), null);
});

test('Issue #1260: instant-open BCADPACK cachedBodies preserve native topology across encodeStudioFile -> readStudioFileWithCache', async () => {
  const doc = mixedSheetAndPlateDoc();
  const bodies = evaluateBodies(doc);
  const cachedBytes = encodeStudioFile(doc, { cachedBodies: bodies });
  const reopened = await readStudioFileWithCache(cachedBytes);
  assert.ok('doc' in reopened);
  assert.ok(reopened.cachedBodies?.length === 2);
  assert.deepEqual(reopened.cachedBodies[0].topology, bodies[0].topology);
  assert.deepEqual(reopened.cachedBodies[1].topology, bodies[1].topology);
  assert.equal(thicknessMap(reopened.doc, reopened.cachedBodies[0]), null);
  assert.ok(thicknessMap(reopened.doc, reopened.cachedBodies[1]));
});

test('Issue #1260: GpuRenderer leaves open sheet neutral with null scalarAt while coloring and hovering solid plate in mixed scene', () => {
  const doc = mixedSheetAndPlateDoc();
  const bodies = evaluateBodies(doc);
  const [sheet, plate] = bodies;
  const maps = mapsOf('thickness', doc, bodies);
  assert.equal(maps.length, 1);

  const hitByMesh = new Map<unknown, { scalar?: number }>();
  const { viewer, setRaycastTarget } = makeFakeViewerWithRaycast(hitByMesh);
  const r = new (GpuRenderer as unknown as new (c: unknown, v: unknown) => GpuRenderer)(
    { clientWidth: 800, clientHeight: 600 },
    viewer,
  );
  r.setBodies(bodies);
  r.setState({
    hoverFace: null,
    hoverEdge: null,
    selectedFaces: [],
    selectedEdges: [],
    selectedBodies: [],
    offsets: new Map(),
    ghostBodies: new Set<number>(),
  });
  r.setScalarMaps(maps);

  const rendererBodies = (r as unknown as {
    bodies: {
      result: BodyResult;
      surface: { visible: boolean; colorMap: unknown; geometry: { field?: unknown } };
      analysisSurface: { visible: boolean; colorMap: unknown; geometry: { field?: unknown } } | null;
    }[];
  }).bodies;

  const sheetEntry = rendererBodies.find(b => b.result.key === sheet.key)!;
  const plateEntry = rendererBodies.find(b => b.result.key === plate.key)!;

  // Open sheet stays neutral: visible original surface, no colorMap, no analysisSurface.
  assert.equal(sheetEntry.analysisSurface ?? null, null);
  assert.equal(sheetEntry.surface.visible, true);
  assert.equal(sheetEntry.surface.colorMap, null);
  assert.equal(sheetEntry.surface.geometry.field, undefined);

  // Solid plate gets refined analysisSurface with thickness colormap.
  assert.ok(plateEntry.analysisSurface);
  assert.ok(plateEntry.analysisSurface.colorMap);
  assert.equal(plateEntry.surface.visible, false);

  const camera = new OrbitCamera();
  // Hovering the open sheet yields null (no numeric hover value), even if raycast returns no scalar.
  hitByMesh.set(sheetEntry.surface, { scalar: 15.88 });
  setRaycastTarget(sheetEntry.surface as never);
  assert.equal(r.scalarAt(10, 10, camera, maps), null);

  // Hovering the solid plate yields its mapped wall thickness.
  hitByMesh.set(plateEntry.analysisSurface, { scalar: 2.0 });
  setRaycastTarget(plateEntry.analysisSurface as never);
  assert.equal(r.scalarAt(10, 10, camera, maps), 2.0);
});

test('Issue #1260: HUD legend renders unavailable state without fake mm values for open sheet and solid-only scale for mixed scene', () => {
  const unavailableHtml = renderToStaticMarkup(
    createElement(ThicknessUnavailableLegend, {
      scope: 'Body mesh',
      reason: 'Unavailable — open surface / sheet body has no solid wall thickness.',
    }),
  );
  assert.match(unavailableHtml, /Wall thickness/);
  assert.match(unavailableHtml, /aria-label="Map value">—/);
  assert.match(unavailableHtml, /Unavailable/);
  assert.doesNotMatch(unavailableHtml, /\d+\.\d+\s*mm|15\.88|1\.00 mm/);

  // ViewDisplayControls renders ThicknessUnavailableLegend when mapKind === 'thickness' and mapLegend === null.
  const viewHtml = renderToStaticMarkup(
    createElement(ViewDisplayControls, {
      doc: emptyDoc(),
      viewport: { current: null },
      cornerRight: { current: null },
      display: {
        effectiveDisplayMode: 'shaded-with-edges',
        displayMode: 'shaded-with-edges',
        displayOpen: false,
        setDisplayOpen: () => {},
        setDisplayMode: () => {},
        clearDisplayModeFailure: () => {},
        isolatedInstances: undefined,
        setIsolatedInstances: () => {},
        isolationSelection: undefined,
      },
      view: {
        ortho: false,
        sketching: false,
        ao: false,
        setAo: () => {},
        theme: 'dark',
        setTheme: () => {},
        rendering: false,
        printing: false,
        viewBackend: 'webgpu',
      },
      section: {
        section: null,
        documentSession: 0,
        setSection: () => {},
        sectionHatchOn: false,
        setSectionHatchOn: () => {},
        sectionBox: { min: [0, 0, 0], max: [10, 10, 10] },
        sectionFacePick: null,
        setSectionFacePick: () => {},
        sketchSection: () => {},
        cameraEye: () => [0, 0, 10] as [number, number, number],
      },
      analysis: {
        analysis: null,
        setAnalysis: () => {},
        mapKind: 'thickness',
        setMapKind: () => {},
        mapLegend: null,
        mapUnavailableReason: 'Unavailable — open surface / sheet body has no solid wall thickness.',
        mapNote: null,
        mapScope: 'Body mesh',
        mapHover: null,
        setMapHover: () => {},
        mouldResult: null,
        mouldSpread: 0,
        setMouldSpread: () => {},
      },
      picking: {
        pickFilter: 'all',
        cyclePickFilter: () => {},
        snapStep: 1,
        cycleSnapStep: () => {},
        setSelection: () => {},
      },
      explodeStore: { get: () => 0, set: () => {}, subscribe: () => () => {} } as never,
    }),
  );
  assert.match(viewHtml, /aria-label="Map legend"/);
  assert.match(viewHtml, /Unavailable — open surface \/ sheet body has no solid wall thickness\./);
  assert.match(viewHtml, /aria-label="Map value">—/);

  // Mixed scene legend uses solid plate's ~2 mm scale and shows unmeasured note.
  const mixedDoc = mixedSheetAndPlateDoc();
  const mixedBodies = evaluateBodies(mixedDoc);
  const [plateMap] = mapsOf('thickness', mixedDoc, mixedBodies);
  const { note } = thicknessAvailability(mixedBodies, [plateMap]);
  const mixedHtml = renderToStaticMarkup(
    createElement(MapLegend, { map: plateMap, hover: null, scope: 'Body mesh', note }),
  );
  assert.match(mixedHtml, /2\.00/);
  assert.match(mixedHtml, /1 surface unmeasured/);
  assert.match(mixedHtml, /aria-label="Map value">—/);
});
