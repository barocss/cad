import test from 'node:test';
import assert from 'node:assert/strict';
import { rectanglePart, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, type BodyResult } from '@barocss/cad-model/engine';
import { createStudioStore } from '../src/state/store';
import { setAnalysisMapAction, setSurfaceAnalysisAction } from '../src/state/store/useStudioSliceAdapters';
import { GpuRenderer } from '../src/viewport/gpuRenderer';
import { draftMap, thicknessMap } from '../src/viewport/scalarMaps';

function evaluateSingle(doc: StudioDoc): BodyResult {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, JSON.stringify(!res.ok && res.error));
  assert.equal(res.bodies.length, 1);
  return res.bodies[0];
}

function makeC01BoxHoleFillet(): StudioDoc {
  let doc = rectanglePart(60, 40, 20);
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [30, 20], radius: 8 } as never);
  doc = withNode(doc, {
    kind: 'fillet',
    parent: { node: 2, side: 'solid' },
    edges: ['n1.side0|n1.top', 'n1.side1|n1.top'],
    radius: 3,
  } as never);
  return doc;
}

function makeMinimalViewer() {
  const meshes: Array<{
    name?: string;
    geometry: { field?: unknown; setScalars(v: unknown): void; dispose(): void };
    material: Record<string, unknown>;
    colorMap: unknown;
    visible: boolean;
    pickable: boolean;
    clipped: boolean;
    cap: boolean;
    capColor: unknown;
    capHatch: unknown;
    pickTransparent: boolean;
    outline: unknown;
    transform: ArrayLike<number>;
    remove(): void;
  }> = [];
  const createGeometry = () => ({
    setColors() {},
    fillColors() {},
    setUVs() {},
    setScalars(v: unknown) { (this as { field?: unknown }).field = v; },
    dispose() {},
  });
  const viewer = {
    add(input: ReturnType<typeof createGeometry> | { topology?: string }, opts: {
      name?: string;
      visible?: boolean;
      pickable?: boolean;
      clipped?: boolean;
      cap?: boolean;
      capColor?: unknown;
      capHatch?: unknown;
      material?: Record<string, unknown>;
    } = {}) {
      const geom = 'setScalars' in input ? input : createGeometry();
      const mesh = {
        name: opts.name,
        geometry: geom,
        material: { ...opts.material },
        colorMap: null as unknown,
        visible: opts.visible ?? true,
        pickable: opts.pickable ?? true,
        clipped: opts.clipped ?? true,
        cap: opts.cap ?? false,
        capColor: opts.capColor ?? null,
        capHatch: opts.capHatch ?? null,
        pickTransparent: false,
        outline: null as unknown,
        transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        remove() {
          const i = meshes.indexOf(this);
          if (i >= 0) meshes.splice(i, 1);
        },
      };
      meshes.push(mesh);
      return mesh;
    },
    createGeometry,
    requestRender() {},
    setBackground() {},
    grid: {},
    dispose() {},
    get meshList() { return meshes; },
    clipPlane: null,
  };
  return { viewer, meshes };
}

test('Issue #1176: Surface shader and Map colormap are mutually exclusive in store actions', () => {
  const store = createStudioStore();
  const vp = store.viewport.store;

  assert.equal(vp.get().analysis, null);
  assert.equal(vp.get().mapKind, null);

  // Enabling Map: thickness leaves Surface clear.
  setAnalysisMapAction(vp, 'thickness');
  assert.equal(vp.get().mapKind, 'thickness');
  assert.equal(vp.get().analysis, null);

  // Enabling Surface: zebra clears Map: thickness and mould overlay state.
  vp.set(prev => ({ ...prev, mouldResult: { dummy: true } as never, mouldSpread: 12 }));
  setSurfaceAnalysisAction(vp, 'zebra');
  assert.equal(vp.get().analysis, 'zebra');
  assert.equal(vp.get().mapKind, null);
  assert.equal(vp.get().mouldResult, null);
  assert.equal(vp.get().mouldSpread, 0);

  // Switching between surface shaders preserves Map === null.
  for (const mode of ['draft', 'curvature', 'overhang'] as const) {
    setSurfaceAnalysisAction(vp, mode);
    assert.equal(vp.get().analysis, mode);
    assert.equal(vp.get().mapKind, null);
  }

  // Enabling Map: access while Surface: overhang is active clears Surface.
  setAnalysisMapAction(vp, 'access');
  assert.equal(vp.get().mapKind, 'access');
  assert.equal(vp.get().analysis, null);

  // Switching across Map kinds preserves Surface === null.
  for (const kind of ['draft', 'parting', 'halves', 'thickness'] as const) {
    setAnalysisMapAction(vp, kind);
    assert.equal(vp.get().mapKind, kind);
    assert.equal(vp.get().analysis, null);
  }

  // Functional updater toggling Surface on clears Map; toggling off leaves both null.
  setSurfaceAnalysisAction(vp, cur => (cur === 'zebra' ? null : 'zebra'));
  assert.equal(vp.get().analysis, 'zebra');
  assert.equal(vp.get().mapKind, null);

  setSurfaceAnalysisAction(vp, cur => (cur === 'zebra' ? null : 'zebra'));
  assert.equal(vp.get().analysis, null);
  assert.equal(vp.get().mapKind, null);

  // Functional updater toggling Map on clears Surface; passing null does not crash.
  setSurfaceAnalysisAction(vp, 'curvature');
  setAnalysisMapAction(vp, cur => (cur === 'thickness' ? null : 'thickness'));
  assert.equal(vp.get().mapKind, 'thickness');
  assert.equal(vp.get().analysis, null);

  setAnalysisMapAction(vp, null);
  assert.equal(vp.get().mapKind, null);
  assert.equal(vp.get().analysis, null);
});

test('Issue #1176: GpuRenderer never renders scalar colormap simultaneously with Surface shader', () => {
  const doc = rectanglePart(40, 30, 10);
  const body = evaluateSingle(doc);
  const { viewer } = makeMinimalViewer();
  const r = new (GpuRenderer as unknown as new (c: unknown, v: unknown) => GpuRenderer)({}, viewer);
  r.setBodies([body]);
  r.setState({
    hoverFace: null,
    hoverEdge: null,
    selectedFaces: [],
    selectedEdges: [],
    selectedBodies: [],
    offsets: new Map(),
    ghostBodies: new Set<number>(),
  });

  const entry = (r as unknown as {
    bodies: {
      surface: { visible: boolean; colorMap: unknown; geometry: { field?: unknown } };
      analysisSurface: { visible: boolean; colorMap: unknown; geometry: { field?: unknown } } | null;
    }[];
  }).bodies[0];

  const tMap = thicknessMap(doc, body);
  assert.ok(tMap);
  r.setScalarMaps([tMap]);
  assert.ok(entry.analysisSurface?.colorMap);
  assert.equal(entry.surface.visible, false);

  // Guard even if caller calls setAnalysis directly without clearing scalarMaps.
  r.setAnalysis('zebra');
  assert.equal(entry.analysisSurface, null);
  assert.equal(entry.surface.visible, true);
  assert.equal(entry.surface.colorMap, null);

  // Switching to a coarse per-triangle map (draftMap) while analysisActive stays suppressed.
  const dMap = draftMap(doc, body, [0, 0, 1], null);
  assert.ok(dMap);
  r.setScalarMaps([dMap]);
  assert.equal(entry.surface.colorMap, null);

  // Clearing surface analysis restores active map rendering cleanly.
  r.setAnalysis(null);
  assert.ok(entry.surface.colorMap);
  assert.equal(entry.surface.geometry.field, dMap.values);
});

test('Issue #1176: Wall Thickness spatial refinement eliminates diagonal coarse triangulation streaks on C01-box-hole-fillet', () => {
  const doc = makeC01BoxHoleFillet();
  const body = evaluateSingle(doc);
  assert.ok(body.volume !== null && Math.abs(body.volume - 43788.208) < 1, `unexpected C01 volume ${body.volume}`);

  const m = thicknessMap(doc, body);
  assert.ok(m);
  assert.equal(m.per, 'triangle');
  assert.ok(m.mesh, 'refined mesh should be produced for thicknessMap');

  const rawTris = body.mesh.indices.length / 3;
  const refinedTris = m.mesh.indices.length / 3;
  assert.equal(m.values.length, refinedTris);
  assert.ok(refinedTris > rawTris * 4, `expected heavy spatial refinement (${refinedTris} vs raw ${rawTris})`);

  // Nominal thickness should reflect the 20 mm slab rather than coarse 13.1 mm triangle artifacts.
  const nominal = m.thresholds.find(t => t.label === 'nominal')?.value ?? NaN;
  assert.ok(Math.abs(nominal - 20) < 0.3, `expected nominal ~20 mm, got ${nominal}`);

  // Check top planar face triangles (z ≈ 20, normal.z > 0.99):
  // 1. On the full-width 20 mm left/right wing slabs (x in [8..19] or [41..52], y in [8..32]),
  //    every refined triangle reads uniformly 20.0 mm without diagonal green/orange streaks.
  // 2. Nowhere on the top face does thickness spike up to coarse 26.2 mm boundary-interpolation artifacts.
  const pos = m.mesh.positions;
  const nrm = m.mesh.normals;
  const idx = m.mesh.indices;
  const wingValues: number[] = [];
  const bridgeValues: number[] = [];
  const rightFaceValues: number[] = [];
  let topMax = -Infinity;
  for (let t = 0; t < refinedTris; t++) {
    const i0 = idx[t * 3] * 3;
    const i1 = idx[t * 3 + 1] * 3;
    const i2 = idx[t * 3 + 2] * 3;
    const nx = (nrm[i0] + nrm[i1] + nrm[i2]) / 3;
    const nz = (nrm[i0 + 2] + nrm[i1 + 2] + nrm[i2 + 2]) / 3;
    const cx = (pos[i0] + pos[i1] + pos[i2]) / 3;
    const cy = (pos[i0 + 1] + pos[i1 + 1] + pos[i2 + 1]) / 3;
    const cz = (pos[i0 + 2] + pos[i1 + 2] + pos[i2 + 2]) / 3;
    if (nx > 0.99 && cy > 4 && cz < 16) {
      rightFaceValues.push(m.values[t]);
    }
    if (nz > 0.99 && Math.abs(cz - 20) < 0.05) {
      topMax = Math.max(topMax, m.values[t]);
      if ((cx > 8 && cx < 19 || cx > 41 && cx < 52) && cy > 8 && cy < 32) {
        wingValues.push(m.values[t]);
      }
      if (cx > 27 && cx < 33 && ((cy > 2 && cy < 11) || (cy > 29 && cy < 38))) {
        bridgeValues.push(m.values[t]);
      }
    }
  }
  assert.ok(wingValues.length > 50, `expected >50 top wing triangles, got ${wingValues.length}`);
  const uniformWingCount = wingValues.filter(v => Math.abs(v - 20) < 0.05).length;
  assert.equal(uniformWingCount, wingValues.length, `expected uniform 20 mm on wings, min=${Math.min(...wingValues)}, max=${Math.max(...wingValues)}`);
  assert.ok(rightFaceValues.length > 50, `expected >50 right end-face triangles, got ${rightFaceValues.length}`);
  const uniformRightCount = rightFaceValues.filter(v => Math.abs(v - 20) < 0.05).length;
  assert.equal(uniformRightCount, rightFaceValues.length, `expected right end-face away from fillets to stay 20 mm without jumping 30 mm to central hole, min=${Math.min(...rightFaceValues)}`);
  assert.ok(topMax <= 20.05, `expected no coarse 26+ mm overshoot on top face, got max=${topMax}`);
  assert.ok(bridgeValues.length > 10, `expected >10 bridge triangles, got ${bridgeValues.length}`);
  const minBridge = Math.min(...bridgeValues);
  assert.ok(Math.abs(minBridge - 12) < 0.3, `expected ~12 mm ligament bridge between R=8 hole and Y wall, got ${minBridge}`);
});

test('Issue #1176: Thin perforated plate reads uniform 2 mm across refined planar slab', () => {
  let doc = rectanglePart(60, 40, 2);
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [30, 20], radius: 5 } as never);
  const body = evaluateSingle(doc);
  const m = thicknessMap(doc, body);
  assert.ok(m);
  assert.ok(m.mesh);
  const nominal = m.thresholds.find(t => t.label === 'nominal')?.value ?? NaN;
  assert.ok(Math.abs(nominal - 2) < 0.05, `expected nominal ~2 mm, got ${nominal}`);

  const pos = m.mesh.positions;
  const nrm = m.mesh.normals;
  const idx = m.mesh.indices;
  const topSlab: number[] = [];
  for (let t = 0; t < m.values.length; t++) {
    const i0 = idx[t * 3] * 3, i1 = idx[t * 3 + 1] * 3, i2 = idx[t * 3 + 2] * 3;
    const nz = (nrm[i0 + 2] + nrm[i1 + 2] + nrm[i2 + 2]) / 3;
    const cx = (pos[i0] + pos[i1] + pos[i2]) / 3;
    const cy = (pos[i0 + 1] + pos[i1 + 1] + pos[i2 + 1]) / 3;
    if (nz > 0.99 && Math.hypot(cx - 30, cy - 20) > 6 && cx > 3 && cx < 57 && cy > 3 && cy < 37) {
      topSlab.push(m.values[t]);
    }
  }
  assert.ok(topSlab.length > 50);
  const exactCount = topSlab.filter(v => Math.abs(v - 2) < 0.05).length;
  assert.equal(exactCount, topSlab.length, `min=${Math.min(...topSlab)}, max=${Math.max(...topSlab)}`);
});
