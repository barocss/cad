import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { encodeBinaryStl } from '@barocss/cad';
import { part } from '@barocss/cad-model/api';
import { rectanglePart, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, evaluatePart, exportStudioStep, stlFor } from '@barocss/cad-model/engine';
import { openImportedFile } from '../src/files/importedFile';
import { ModelExportDialogs } from '../src/files/ModelExportDialogs';
import { circularSagittaMM, computeStlApproximation } from '../src/files/stlApproximation';
import type { ModelExportController } from '../src/files/useModelExports';
import { useSpecificationActions } from '../src/state/useSpecificationActions';

type StudioNotice = Parameters<Parameters<typeof openImportedFile>[1]['onNotice']>[0];

const nativeHoledPlateDoc = () => part('mounting-plate')
  .box({ w: 40, d: 30, h: 12 })
  .hole(b => b.faces().facing('+z'), { d: 10, x: 20, y: 15 })
  .doc;

test('XCHG-06 / XCHG-08: Studio STL approximation report declares units, sampling, chord sagitta and bounds matching exported STL', () => {
  const doc = nativeHoledPlateDoc();
  const evaluated = evaluateDoc(doc, 1);
  assert.ok(evaluated.ok);
  const [body] = evaluated.bodies;

  const draft = computeStlApproximation(evaluated.bodies, '8', false);
  const standard = computeStlApproximation(evaluated.bodies, '16', false);
  const fine = computeStlApproximation(evaluated.bodies, '32', false);
  const auto = computeStlApproximation(evaluated.bodies, 'automatic', false);

  assert.equal(standard.unit, 'mm');
  assert.equal(standard.unitEmbedded, false);
  assert.equal(standard.coordinateType, 'float32');
  assert.deepEqual(standard.boundsMM?.size, [40, 30, 12]);
  assert.equal(standard.maxRadiusMM, 5);
  assert.equal(auto.segmentsPerQuarter, 16);
  assert.equal(auto.mayFallbackToDisplayMesh, true);
  assert.equal(fine.mayFallbackToDisplayMesh, false);

  // Declared sagitta shrinks monotonically from Draft 8 -> Standard 16 -> Fine 32.
  assert.ok(draft.maxCircularSagittaMM !== null && standard.maxCircularSagittaMM !== null && fine.maxCircularSagittaMM !== null);
  assert.ok(Math.abs(draft.maxCircularSagittaMM - circularSagittaMM(5, 8)) < 1e-12);
  assert.ok(Math.abs(standard.maxCircularSagittaMM - circularSagittaMM(5, 16)) < 1e-12);
  assert.ok(Math.abs(fine.maxCircularSagittaMM - circularSagittaMM(5, 32)) < 1e-12);
  assert.ok(draft.maxCircularSagittaMM > standard.maxCircularSagittaMM);
  assert.ok(standard.maxCircularSagittaMM > fine.maxCircularSagittaMM);

  // Independently parse exported Standard 16 binary STL and verify bounds match declared approximation report.
  const stlBytes = stlFor(doc, body.key, { segmentsPerQuarter: 16 });
  assert.ok(stlBytes);
  const view = new DataView(stlBytes.buffer, stlBytes.byteOffset, stlBytes.byteLength);
  const count = view.getUint32(80, true);
  assert.equal(stlBytes.byteLength, 84 + 50 * count);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < count; t++) {
    const base = 84 + t * 50;
    for (let v = 0; v < 3; v++) {
      for (let k = 0; k < 3; k++) {
        const c = view.getFloat32(base + 12 + v * 12 + k * 4, true);
        min[k] = Math.min(min[k], c);
        max[k] = Math.max(max[k], c);
      }
    }
  }
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs((max[k] - min[k]) - standard.boundsMM!.size[k]) <= 1e-5);
  }

  // Planar-only part reports 0 mm chord deviation.
  const planarEval = evaluateDoc(rectanglePart(20, 10, 5), 1);
  assert.ok(planarEval.ok);
  const planarReport = computeStlApproximation(planarEval.bodies, '16', false);
  assert.equal(planarReport.maxCircularSagittaMM, 0);
  assert.match(planarReport.compactSummary, /planar \(0 mm chord\)/);

  // ModelExportDialogs renders units, sampling, chord sagitta, and keeps AuditDisclosure collapsed by default.
  const controller = {
    stlAsk: true,
    stlQuality: '16',
    stlBusy: false,
    stlLossHint: 'Triangles only. Coordinates use millimetres. STL leaves out the unit setting, colours, body names and editable CAD data.',
    stlApproximation: standard,
    stlTargets: [{ key: body.key, name: 'Mounting Plate', hidden: false, open: false, type: 'Solid', boundaries: '7 faces' }],
    stlCancelButton: { current: null },
    changeStlQuality: () => {},
    cancelStlExport: () => {},
    exportStl: async () => {},
  } as unknown as ModelExportController;
  const html = renderToStaticMarkup(createElement(ModelExportDialogs, { controller }));
  assert.match(html, /Binary STL \(mm, unitless\)/);
  assert.match(html, /16 seg\/90°/);
  assert.match(html, /40 × 30 × 12 mm/);
  assert.match(html, /aria-label="STL approximation report"/);
  assert.match(html, /not a watertightness or manufacturing certificate/);
  assert.doesNotMatch(html, /<details[^>]*\sopen(?:=|\s|>)/);
});

test('XCHG-09: Studio Open refuses malformed, truncated, NaN and empty STL files with typed MESH_BREP without touching the native part', async () => {
  const nativeDoc = nativeHoledPlateDoc();
  const snapshot = JSON.stringify(nativeDoc);
  const validBin = encodeBinaryStl(
    [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 0, 10],
    [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3],
    'solid hdr',
  );
  const nanBin = validBin.slice();
  new DataView(nanBin.buffer).setFloat32(84 + 12, NaN, true);

  const badFiles = [
    new File([new Uint8Array(84)], 'empty-binary.stl', { type: 'model/stl' }),
    new File([validBin.slice(0, validBin.length - 15)], 'truncated-solid-header.stl', { type: 'model/stl' }),
    new File([nanBin], 'nan-coords.stl', { type: 'model/stl' }),
    new File(['solid empty\nendsolid empty\n'], 'empty-ascii.stl', { type: 'model/stl' }),
    new File(['solid trunc\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\n'], 'truncated-ascii.stl', { type: 'model/stl' }),
    new File(['not an stl at all'], 'garbage.stl', { type: 'model/stl' }),
  ];

  for (const file of badFiles) {
    const notices: StudioNotice[] = [];
    let meshAsked = false;
    let opened = false;
    await openImportedFile(file, {
      doc: nativeDoc,
      ownership: { isCurrent: () => true },
      worker: { engine: {} as never, nextRevision: () => 1 },
      mesh: {
        setStage() {},
        setRepairAsk() {},
        setMeshAsk() { meshAsked = true; },
      },
      changes: {
        onOpened() { opened = true; },
        commitDirect: () => true,
        fitLater() {},
      },
      onNotice(notice) { notices.push(notice); },
    });
    assert.equal(meshAsked, false, `${file.name} must not open Mesh units dialog`);
    assert.equal(opened, false, `${file.name} must not replace the native part`);
    assert.equal(notices.length, 1, `${file.name} must emit one refusal notice`);
    assert.equal(notices[0].title, 'Could not open this file');
    assert.match(notices[0].hint, /Your part is unchanged\./);
    assert.match(notices[0].detail, /^\[MESH_BREP\] /);
    assert.equal(JSON.stringify(nativeDoc), snapshot);
  }
});

test('XCHG-09: adding unsupported or malformed mesh reference preserves existing native part and native STEP reference', async () => {
  const baseDoc = nativeHoledPlateDoc();
  const baseEval = evaluatePart(baseDoc, 1);
  assert.ok(baseEval.ok);
  const stepText = exportStudioStep(rectanglePart(8, 8, 4), { name: 'existing-native-ref' }).text;

  // First add a valid native STEP reference.
  let currentDoc: StudioDoc = baseDoc;
  const notices: StudioNotice[] = [];
  const commits: StudioDoc[] = [];
  const revision = { current: 10 };
  const makeActions = (doc: StudioDoc) => useSpecificationActions({
    doc,
    bodies: baseEval.bodies,
    revision,
    engine: {
      async part(input: StudioDoc, rev: number, slot: 'read') {
        return evaluatePart(input, rev, 8, slot);
      },
    } as unknown as Parameters<typeof useSpecificationActions>[0]['engine'],
    commit(next) { currentDoc = next; commits.push(next); return true; },
    setToast(notice) { notices.push(notice); },
    setChat() {},
    setChatOutbox() {},
  });

  await makeActions(currentDoc).addReferenceFile(new File([stepText], 'native-control.step'));
  assert.equal(commits.length, 1);
  assert.equal(currentDoc.references?.references.length, 1);
  const intactSnapshot = JSON.stringify(currentDoc);

  // Now attempt unsupported and malformed mesh files against the document holding the native reference.
  const nanBinary = new Uint8Array(84 + 50);
  const view = new DataView(nanBinary.buffer);
  view.setUint32(80, 1, true);
  view.setFloat32(84 + 12, NaN, true);

  for (const [file, pattern] of [
    [new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'hold.3mf'), /unsupported mesh format "\.3mf"/],
    [new File(['ply\nformat ascii 1.0\n'], 'scan.ply'), /unsupported mesh format "\.ply"/],
    [new File([new Uint8Array(84)], 'zero.stl'), /no triangles/],
    [new File([nanBinary], 'nan.stl'), /not a finite number/],
  ] as const) {
    const beforeNotices = notices.length;
    await assert.doesNotReject(makeActions(currentDoc).addReferenceFile(file));
    assert.equal(notices.length, beforeNotices + 1);
    assert.equal(notices.at(-1)!.title, 'Reference not changed');
    assert.match(notices.at(-1)!.hint, pattern);
    assert.equal(commits.length, 1, `${file.name} must not commit`);
    assert.equal(JSON.stringify(currentDoc), intactSnapshot, `${file.name} must keep native part and ref1 intact`);
  }
});
