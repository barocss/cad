import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { encodeStudioFile, readStudioFileWithCache, rectanglePart, cylinderPart, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, partBreps, bodyMesh, type BodyResult } from '@barocss/cad-model/engine';
import { withLook, bodyIdentityProvenance } from '@barocss/cad-model/app';
import { MATERIALS } from '@barocss/cad-model/library/materials';
import { SelectionInspector } from '../src/ui/SelectionInspector';
import { MeasurementInspector } from '../src/ui/MeasurementInspector';
import { ReferencesPanel } from '../src/ui/ReferencesPanel';
import { InstanceLooksControls } from '../src/ui/InstanceLooks';
import { emptySel } from '../src/app/studioConstants';

function renderSelection(doc: StudioDoc, bodies: BodyResult[], selection: typeof emptySel, defaultMaterial = 'al6061') {
  return renderToStaticMarkup(createElement(SelectionInspector, {
    model: { doc, evaluated: doc, bodies, fresh: true, busy: false, massReady: true },
    selection,
    materialSettings: { material: defaultMaterial, setMaterial() {} },
    display: { showBox: false, setShowBox() {}, inertiaAt: 'centre', setInertiaAt() {} },
    changes: {
      commit() { return true; },
      setSelection() {},
      edgesToCurves() {},
      async loadBendTable() {},
      setFlatView() {},
      setCutListView() {},
      separate() {},
    },
    children: null,
  }));
}

test('816 Studio inspector displays exact native bounds on coarse bodies, density provenance, SI inertia, and body/unit identity', () => {
  const rotCyl = withNode(cylinderPart(12, 30), { kind: 'rotate', parent: { node: 1, side: 'solid' }, axis: 'z', angle: 22.5 });
  const baseDoc = withLook(rotCyl, { key: 'b1' } as never, { material: 'steel', name: 'Steel Cylinder' });
  const evalFine = evaluateDoc(baseDoc, 8);
  assert.ok(evalFine.ok);
  const fineBody = evalFine.bodies[0];
  const [{ brep }] = partBreps(baseDoc);
  const coarseMesh = bodyMesh(brep, 1, 1);
  // Coarse q=1 rotated cylinder mesh undershoots +/-12 -> ~11.08 (width ~23.09 mm), while nativeBounds stay exact 24 x 24 x 30 mm
  assert.ok(coarseMesh.bounds.max[0] - coarseMesh.bounds.min[0] < 23.5, JSON.stringify(coarseMesh.bounds));
  const coarseBody: BodyResult = { ...fineBody, mesh: coarseMesh };

  const html = renderSelection(baseDoc, [coarseBody], { ...emptySel, bodies: [0] });
  assert.match(html, /Bounds <b>24 × 24 × 30 mm<\/b>/);
  assert.doesNotMatch(html, /Bounds <b>.*\(mesh\)<\/b>/);
  assert.match(html, /aria-label="Body identity"[^>]*>Identity <b>b2 · n2\.solid<\/b>/);
  assert.match(html, /aria-label="Body units"[^>]*>Units <b>mm \(MMGS\)<\/b>/);
  assert.match(html, /aria-label="Material density"[^>]*><span>Density<span class="muted"> · steel<\/span><\/span><b>7\.85 g\/cm³<\/b>/);
  assert.match(html, /aria-label="Mass method"[^>]*>Mass method <b>/);
  assert.match(html, /aria-label="Density SI"[^>]*>Density SI <b>7850 kg\/m³<\/b>/);
  assert.match(html, /aria-label="Mass in SI"[^>]*>Mass SI <b>.* kg<\/b>/);
  assert.match(html, /aria-label="Inertia in SI"[^>]*>Ixx\.\.Izz SI <b>.* kg·m²<\/b>/);
});

test('816 Studio inspector surfaces native area/length without (mesh) and shows (mesh) only for fallback', () => {
  const doc = rectanglePart(20, 10, 5);
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  const b = ev.bodies[0];

  // Single curved face with nativeArea -> exact area, no (mesh) tag
  const nativeFaceIdx = 0;
  const nativeMesh = {
    ...b.mesh,
    faces: b.mesh.faces.map((f, idx) => idx === nativeFaceIdx
      ? { ...f, kind: 'curved' as const, area: 180, nativeArea: 251.33, radius: 4 }
      : f),
  };
  const nativeFaceHtml = renderSelection(doc, [{ ...b, mesh: nativeMesh }], { ...emptySel, faces: [{ body: 0, face: nativeFaceIdx }], bodies: [] });
  assert.match(nativeFaceHtml, /aria-label="Face area"[^>]*>Area <b>251\.33 mm²<\/b>/);
  assert.doesNotMatch(nativeFaceHtml, /Area <b>.*\(mesh\)<\/b>/);

  // Curved edge with nativeLength vs without nativeLength in SelectionInspector & MeasurementInspector
  const nativeEdgeMesh = {
    ...b.mesh,
    edges: b.mesh.edges.map((e, idx) => idx === 0
      ? { ...e, straight: false, nativeLength: 31.42 }
      : e),
    edgeLines: Float64Array.from([0, 0, 0, 10, 0, 0, 10, 0, 0, 20, 0, 0]),
    edgeOfSegment: Float32Array.from([0, 0, 0, 0]),
  };
  const edgeHtml = renderSelection(doc, [{ ...b, mesh: nativeEdgeMesh }], { ...emptySel, faces: [], edges: [{ body: 0, edge: 0 }], bodies: [] });
  assert.match(edgeHtml, /Length <b>31\.42 mm<\/b>/);
  assert.doesNotMatch(edgeHtml, /Length <b>.*\(mesh\)<\/b>/);

  const fallbackEdgeMesh = {
    ...nativeEdgeMesh,
    edges: nativeEdgeMesh.edges.map((e, idx) => idx === 0 ? { ...e, nativeLength: undefined } : e),
  };
  const fallbackEdgeHtml = renderSelection(doc, [{ ...b, mesh: fallbackEdgeMesh }], { ...emptySel, faces: [], edges: [{ body: 0, edge: 0 }], bodies: [] });
  assert.match(fallbackEdgeHtml, /Length <b>20 mm \(mesh\)<\/b>/);

  const measFallbackHtml = renderToStaticMarkup(createElement(MeasurementInspector, {
    pickFilter: 'all',
    targets: [{ pick: { body: 0, edge: 0 }, body: 'b1', label: 'Block', mesh: fallbackEdgeMesh }],
    items: [{ pick: { body: 0, edge: 0 }, mesh: fallbackEdgeMesh }],
    measured: null,
    onClose() {},
  }));
  assert.match(measFallbackHtml, /Length <b>20 mm \(mesh\)<\/b>/);
});

test('816 Reference panel, Instance looks, and BCAD+cache Save/fresh Open preserve units, density, material & identity', async () => {
  const inchStep = "ISO-10303-21;\nDATA;\n#1=(LENGTH_UNIT()NAMED_UNIT(*)CONVERSION_BASED_UNIT('INCH',#2));\nENDSEC;\nEND-ISO-10303-21;";
  const baseBox = withLook(rectanglePart(30, 20, 10), { key: 'b1' } as never, { material: 'steel', name: 'Steel Base' });
  const docWithRef: StudioDoc = {
    ...baseBox,
    references: {
      version: 1,
      references: [{
        id: 'ref-inch-1',
        name: 'Jig Plate',
        source: { step: inchStep },
        at: { position: [0, 0, 0], rotation: [0, 0, 0] },
      }],
      datums: [],
      keepouts: [],
    },
  };
  const ev = evaluateDoc(docWithRef, 1);
  assert.ok(ev.ok);

  const refHtml = renderToStaticMarkup(createElement(ReferencesPanel, {
    set: docWithRef.references!,
    local: new Map([['ref-inch-1', ev.bodies]]),
    verdicts: [],
    onAddFile() {},
    onPlace() {},
    onDatum() {},
    onEnvelope() {},
    onRemove() {},
  }));
  assert.match(refHtml, /ref-inch-1.*STEP \(inches ×25\.4 → mm\)/);

  const steelDensity = MATERIALS.find(m => m.id === 'steel')!.density;
  const lookHtml = renderToStaticMarkup(createElement(InstanceLooksControls, {
    rows: [{
      key: 'b1',
      name: 'Steel Base',
      look: {
        color: undefined,
        material: 'steel',
        hidden: false,
        ghost: false,
        faces: {},
        from: { color: 'definition', material: 'occurrence', hidden: 'definition', ghost: 'definition', faces: {} },
      },
    }],
    onSet() {},
    onReset() {},
  }));
  assert.match(lookHtml, new RegExp(`${steelDensity} g/cm³`));

  // Save with BCADPACK display mesh cache + open fresh: exact boundsBasis/nativeBounds, material, density, and ref identity remain identical
  const saved = encodeStudioFile(docWithRef, { cachedBodies: ev.bodies });
  const opened = await readStudioFileWithCache(saved);
  assert.ok('doc' in opened, JSON.stringify(opened));
  assert.ok(opened.cachedBodies?.length === 1);
  const reEvaluated = evaluateDoc(opened.doc, 1);
  assert.ok(reEvaluated.ok);
  const beforeHtml = renderSelection(docWithRef, ev.bodies, { ...emptySel, bodies: [0] });
  const cacheHtml = renderSelection(opened.doc, opened.cachedBodies!, { ...emptySel, bodies: [0] });
  const freshEvalHtml = renderSelection(opened.doc, reEvaluated.bodies, { ...emptySel, bodies: [0] });
  assert.equal(cacheHtml, beforeHtml);
  assert.equal(freshEvalHtml, beforeHtml);
  assert.deepEqual(
    bodyIdentityProvenance(opened.doc, reEvaluated.bodies[0], 'al6061'),
    bodyIdentityProvenance(docWithRef, ev.bodies[0], 'al6061'),
  );
});
