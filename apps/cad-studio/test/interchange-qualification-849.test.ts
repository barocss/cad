import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { encodeBinaryStl } from '@barocss/cad';
import { part } from '@barocss/cad-model/api';
import { withLook } from '@barocss/cad-model/app';
import { withNode, type StudioDoc } from '@barocss/cad-model/doc';
import {
  directIGESReport,
  emptyDirect,
  evaluateDoc,
  exportStudioStep,
  importSource,
  stlFor,
} from '@barocss/cad-model/engine';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { MM_PER_INCH } from '@barocss/cad-model/util/units';
import { openImportedFile } from '../src/files/importedFile';
import { ModelExportDialogs } from '../src/files/ModelExportDialogs';
import { StepExportPanel } from '../src/files/StepExportPanel';
import { createStepPreparation, type StepOwner, type StepPreview } from '../src/files/stepExportPreparation';
import {
  circularSagittaMM,
  computeStlApproximation,
  rescaleBinaryStl,
} from '../src/files/stlApproximation';
import type { ModelExportController } from '../src/files/useModelExports';

type StudioNotice = Parameters<Parameters<typeof openImportedFile>[1]['onNotice']>[0];

function createStudioMultiBodyDoc(): StudioDoc {
  const plate = part('plate-849')
    .box({ w: 50.8, d: 30, h: 12 })
    .hole(b => b.faces().facing('+z'), { d: 10, x: 25.4, y: 15 })
    .doc;
  let doc = withNode(plate, { kind: 'sketch', profile: 'rectangle', min: [0, 40], max: [20, 50] });
  doc = withNode(doc, { kind: 'extrude', sketch: doc.nodes.length - 1, height: 8 });
  const evaluated = evaluateDoc(doc, 1);
  assert.ok(evaluated.ok);
  let styled = withLook(doc, evaluated.bodies[0], { name: 'Mounting Plate', material: 'al6061', color: '#3b82f6' });
  styled = withLook(styled, evaluated.bodies[1], { name: 'Hidden Jig', material: 'pla', color: '#94a3b8', hidden: true });
  return {
    ...styled,
    parameters: { plateWidth: 50.8 },
    references: {
      version: 1,
      references: [],
      keepouts: [],
      datums: [
        { id: 'datum_a', name: 'Datum A', kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      ],
    },
    direct: importSource(
      emptyDirect(),
      `@model studio_direct_849 { version:0; length-unit:mm;
        @curve #guide_profile_alpha { type:nurbs; degree:2; knots:[0,0,0,1,1,1]; control-points:[[0,0,0],[25.4,15,0],[50.8,0,0]]; weights:[1,0.7071067811865476,1]; }
      }`,
      'studio849',
    ),
  };
}

function binaryStlBounds(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  assert.equal(bytes.byteLength, 84 + 50 * count);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < count; t++) {
    const base = 84 + t * 50;
    for (let v = 0; v < 3; v++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = view.getFloat32(base + 12 + v * 12 + axis * 4, true);
        assert.ok(Number.isFinite(value));
        min[axis] = Math.min(min[axis], value);
        max[axis] = Math.max(max[axis], value);
      }
    }
  }
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]] as [number, number, number];
}

test('XCHG-01 / XCHG-08: Studio STL export dialog supports independent target selection, mm/m/in unit propagation and live approximation/loss reporting', () => {
  const doc = createStudioMultiBodyDoc();
  const rev = revisionOf(doc);
  const evaluated = evaluateDoc(doc, 1);
  assert.ok(evaluated.ok);
  const [plateBody, hiddenJigBody] = evaluated.bodies;

  // Target = visible root bodies only, Unit = inches (50.8 mm == 2.0 in).
  const approxIn = computeStlApproximation([plateBody], '16', false, {
    unit: 'in',
    targetScope: 'visible',
    targetLabel: 'Visible root bodies (1)',
    omittedHiddenCount: 1,
    sourceRevision: rev,
  });
  assert.equal(approxIn.unit, 'in');
  assert.equal(approxIn.unitEmbedded, false);
  assert.equal(approxIn.targetScope, 'visible');
  assert.ok(Math.abs(approxIn.boundsInUnit!.size[0] - 2.0) < 1e-9);
  assert.ok(Math.abs(approxIn.maxCircularSagittaInUnit! - circularSagittaMM(5, 16) / MM_PER_INCH) < 1e-12);
  assert.match(approxIn.compactSummary, /Binary STL \(in, unitless\)/);
  assert.match(approxIn.compactSummary, /2 × 1\.181 × 0\.472 in/);
  assert.ok(approxIn.approximationLines.some(line => line.includes('Export target: Visible root bodies (1) (1 hidden excluded)')));
  assert.ok(approxIn.approximationLines.some(line => line.includes(`Source revision: ${rev}`)));

  // Rescaled binary STL matches declared bounds across mm, m and in.
  const stlMM = stlFor(doc, plateBody.key, { segmentsPerQuarter: 16 });
  assert.ok(stlMM);
  const stlIn = rescaleBinaryStl(stlMM, 'in', 'barocss plate (in)');
  const stlM = rescaleBinaryStl(stlMM, 'm', 'barocss plate (m)');
  const sizeIn = binaryStlBounds(stlIn);
  const sizeM = binaryStlBounds(stlM);
  assert.ok(Math.abs(sizeIn[0] - 2.0) < 1e-5);
  assert.ok(Math.abs(sizeIn[1] - 30 / MM_PER_INCH) < 1e-5);
  assert.ok(Math.abs(sizeM[0] - 0.0508) < 1e-6);

  // ModelExportDialogs renders Target and Units selectors + scaled summary + collapsed AuditDisclosure.
  const controller = {
    stlAsk: true,
    stlQuality: '16',
    stlTarget: 'visible',
    stlTargetOptions: [
      { value: 'all', label: 'All root bodies (2)' },
      { value: 'visible', label: 'Visible root bodies (1)' },
      { value: `body:${plateBody.key}`, label: 'Body: Mounting Plate' },
      { value: `body:${hiddenJigBody.key}`, label: 'Body: Hidden Jig [hidden]' },
    ],
    stlUnit: 'in',
    stlBusy: false,
    stlLossHint: 'Triangles only. Coordinates use inches. STL leaves out the unit setting, colours, body names and editable CAD data.',
    stlApproximation: approxIn,
    stlTargets: [{ key: plateBody.key, name: 'Mounting Plate', hidden: false, open: false, type: 'Solid', boundaries: '7 faces' }],
    stlCancelButton: { current: null },
    changeStlQuality: () => {},
    changeStlTarget: () => {},
    changeStlUnit: () => {},
    cancelStlExport: () => {},
    exportStl: async () => {},
  } as unknown as ModelExportController;

  const html = renderToStaticMarkup(createElement(ModelExportDialogs, { controller }));
  assert.match(html, /aria-label="STL export target"/);
  assert.match(html, /aria-label="STL export unit"/);
  assert.match(html, /Visible root bodies \(1\)/);
  assert.match(html, /Inches \(in\)/);
  assert.match(html, /Binary STL \(in, unitless\)/);
  assert.match(html, /data-cad-scope="visible"/);
  assert.doesNotMatch(html, /<details[^>]*\sopen(?:=|\s|>)/);
});

test('XCHG-01 / XCHG-08: Studio StepExportPanel and IGES report expose embedded mm units, source revision, root scope and losses', async () => {
  const doc = createStudioMultiBodyDoc();
  const rev = revisionOf(doc);

  let preview: StepPreview | null = null;
  const owner: StepOwner = {
    doc,
    shown: doc,
    evaluated: doc,
    name: 'plate-849',
    fresh: true,
    hasBody: true,
    hasMeshes: false,
    hasVisibleMeshes: false,
  };
  const prep = createStepPreparation({
    current: () => owner,
    step: async (d, name, meshes, rootScope) => exportStudioStep(d, { name, meshes, rootScope }),
    changed: value => { preview = value; },
    notice: () => {},
    download: () => {},
  });

  await prep.prepare('auto', 'visible');
  assert.ok(preview);
  const ready = preview as StepPreview;
  assert.equal(ready.stage, 'ready');
  assert.equal(ready.source, rev);
  assert.equal(ready.scope?.excludedHiddenRootBodies, 1);
  assert.ok(ready.losses.some(loss => loss.includes('feature history')));
  assert.ok(ready.losses.some(loss => loss.includes('Direct')));

  const stepHtml = renderToStaticMarkup(
    createElement(StepExportPanel, {
      controller: {
        stepPreview: ready,
        clearStepAsk: () => {},
        exportStepFile: async () => {},
        downloadStep: () => {},
      } as unknown as ModelExportController,
    }),
  );
  assert.match(stepHtml, /mm · embedded \(ISO 10303-21\)/);
  assert.match(stepHtml, new RegExp(`Source revision: ${rev}`));
  assert.match(stepHtml, /1 hidden root excluded/);
  assert.match(stepHtml, /aria-label="STEP loss report"/);
  assert.doesNotMatch(stepHtml, /<details[^>]*\sopen(?:=|\s|>)/);

  // Bounded IGES report is exposed cleanly from the same native document's Direct geometry.
  const iges = directIGESReport(doc.direct!, 'plate-849');
  assert.equal(iges.report.lengthUnit, 'mm');
  assert.equal(iges.report.geometryLossScope, 'selected-raw-curves-and-untrimmed-surfaces');
  assert.deepEqual(iges.report.unsupported, ['trimmed-faces', 'topology', 'solid-models']);
});

test('XCHG-09: Studio openImportedFile refuses corrupt STEP, unsupported STEP units, corrupt IGES, corrupt STL and unsupported DWG while preserving the accepted project', async () => {
  const acceptedDoc = createStudioMultiBodyDoc();
  const snapshot = JSON.stringify(acceptedDoc);

  const badConversionStep = `ISO-10303-21;\nDATA;\n#1=(CONVERSION_BASED_UNIT('CUBIT',#2)LENGTH_UNIT()NAMED_UNIT(#3));\nENDSEC;\nEND-ISO-10303-21;`;
  const validStl = encodeBinaryStl(
    [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10],
    [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3],
    'solid test',
  );

  const cases: Array<{ file: File; expectedCode?: string; titleMatch: RegExp; hintMatch: RegExp }> = [
    {
      file: new File([badConversionStep], 'bad-unit.step', { type: 'model/step' }),
      expectedCode: 'NOT_READ',
      titleMatch: /Could not open this file/,
      hintMatch: /Your part is unchanged/,
    },
    {
      file: new File(['NOT VALID IGES'], 'corrupt.igs', { type: 'model/iges' }),
      expectedCode: 'IGES_READ',
      titleMatch: /Could not open this file/,
      hintMatch: /Your part is unchanged/,
    },
    {
      file: new File([validStl.slice(0, validStl.length - 12)], 'truncated.stl', { type: 'model/stl' }),
      expectedCode: 'MESH_BREP',
      titleMatch: /Could not open this file/,
      hintMatch: /Your part is unchanged/,
    },
    {
      file: new File(['@model broken { invalid syntax'], 'corrupt.barocad', { type: 'text/plain' }),
      titleMatch: /Could not open this file/,
      hintMatch: /Your part is unchanged/,
    },
    {
      file: new File(['AC1032'], 'drawing.dwg', { type: 'application/octet-stream' }),
      titleMatch: /DWG files are not read/,
      hintMatch: /DXF|STEP/i,
    },
  ];

  for (const item of cases) {
    const notices: StudioNotice[] = [];
    let opened = false;
    let directCommitted = false;
    let meshAsked = false;

    await openImportedFile(item.file, {
      doc: acceptedDoc,
      ownership: { isCurrent: () => true },
      worker: { engine: {} as never, nextRevision: () => 1 },
      mesh: {
        setStage() {},
        setRepairAsk() {},
        setMeshAsk() { meshAsked = true; },
      },
      changes: {
        onOpened() { opened = true; },
        commitDirect() { directCommitted = true; return true; },
        fitLater() {},
      },
      onNotice(notice) { notices.push(notice); },
    });

    assert.equal(opened, false, `${item.file.name} must not replace the accepted project`);
    assert.equal(directCommitted, false, `${item.file.name} must not mutate Direct geometry`);
    assert.equal(meshAsked, false, `${item.file.name} must not open Mesh units dialog`);
    assert.equal(notices.length, 1, `${item.file.name} must emit one refusal notice`);
    assert.match(notices[0].title, item.titleMatch);
    assert.match(notices[0].hint, item.hintMatch);
    if (item.expectedCode) {
      assert.match(notices[0].detail, new RegExp(`^\\[${item.expectedCode}\\] `));
    }
    assert.equal(JSON.stringify(acceptedDoc), snapshot);
  }
});
