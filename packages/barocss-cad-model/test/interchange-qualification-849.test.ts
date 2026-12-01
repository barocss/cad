import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { BarocssError, encodeBinaryStl, readStl } from '@barocss/cad';
import { Part, kernelBackend, part as cadPart } from '@barocss/cad/api';
import { part } from '../src/api/index';
import { withLook } from '../src/app/bodies';
import { emptyDoc, placedDoc, withNode, type PartInstance, type StudioDoc } from '../src/engine/doc';
import {
  directIGES,
  directIGESReport,
  emptyDirect,
  geometryOf,
  importIGESFile,
  importSource,
} from '../src/engine/direct';
import { evaluateDoc, exportStudioStep, stlFor } from '../src/engine/evaluate';
import { meshInMM, readMeshFile } from '../src/engine/meshImport';
import { isRefusal } from '../src/engine/refusal';
import { stepLengthUnit } from '../src/engine/stepUnits';
import { threeMfModelOf } from '../src/print/export3mf';
import { write3mf, type ThreeMfLengthUnit } from '../src/print/threemf';
import { sketchDxf } from '../src/sketch/dxf';
import { sourceRecord } from '../src/team/source';
import { revisionOf } from '../src/util/revision';
import { MM_PER_INCH } from '../src/util/units';

const FIXED_TIMESTAMP = '2026-11-01T00:00:00';

const DIRECT_NURBS_SOURCE = `@model exchange_direct_849 { version:0; length-unit:mm;
  @curve #guide_profile_alpha { type:nurbs; degree:2; knots:[0,0,0,1,1,1]; control-points:[[0,0,0],[25.4,15,0],[50.8,0,0]]; weights:[1,0.7071067811865476,1]; }
  @surface #guide_profile_beta { type:nurbs; degree-u:1; degree-v:1; knots-u:[2,2,5,5]; knots-v:[7,7,11,11]; control-points:[[[0,0,16],[0,25.4,16]],[[50.8,0,16],[50.8,25.4,20]]]; weights:[[1,2],[3,4]]; }
}`;

function createRichQualifiedDoc(): StudioDoc {
  // Primary root body: 50.8 mm (2.0 in) x 30 mm x 12 mm plate with Ø10 mm through-hole.
  const basePlate = part('mounting-plate')
    .box({ w: 50.8, d: 30, h: 12 })
    .hole(b => b.faces().facing('+z'), { d: 10, x: 25.4, y: 15 })
    .doc;

  // Second root body (hidden fixture jig) to test visible vs all target selection.
  let withHidden = withNode(basePlate, { kind: 'sketch', profile: 'rectangle', min: [0, 40], max: [20, 50] });
  withHidden = withNode(withHidden, { kind: 'extrude', sketch: withHidden.nodes.length - 1, height: 8 });

  // Evaluate once to attach persistent body looks cleanly.
  const evalCheck = evaluateDoc(withHidden, 1);
  assert.ok(evalCheck.ok, evalCheck.ok ? '' : evalCheck.error.detail);
  assert.equal(evalCheck.bodies.length, 2);
  let styled = withLook(withHidden, evalCheck.bodies[0], { name: 'Mounting Plate', material: 'al6061', color: '#3b82f6' });
  styled = withLook(styled, evalCheck.bodies[1], { name: 'Hidden Jig', material: 'pla', color: '#94a3b8', hidden: true });

  // Placed assembly occurrence (spacer block).
  const spacerDoc = part('spacer-block').box({ w: 12, d: 12, h: 10 }).doc;
  const spacerInstance: PartInstance = {
    id: 'inst_spacer_01',
    name: 'Spacer Mount',
    doc: spacerDoc,
    position: [70, 0, 0],
    rotation: [0, 0, 90],
    part: { id: 'spacer_def', rev: '1', source: 'Spacer Definition' },
  };

  const direct = importSource(emptyDirect(), DIRECT_NURBS_SOURCE, 'direct849');

  return {
    ...styled,
    parameters: { plateWidth: 50.8, plateDepth: 30 },
    instances: [spacerInstance],
    drawing: { sheet: 'A4', projection: 'third', hidden: true, dimensions: [] },
    references: {
      version: 1,
      references: [],
      keepouts: [],
      datums: [
        { id: 'datum_origin', name: 'Datum A', kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      ],
    },
    direct,
  };
}

function parseBinaryStlBounds(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = new TextDecoder('ascii').decode(bytes.subarray(0, 80)).replace(/\0+$/, '');
  const triangles = view.getUint32(80, true);
  assert.equal(bytes.byteLength, 84 + 50 * triangles);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < triangles; t++) {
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
  return { header, triangles, min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] as [number, number, number] };
}

function rescaleBinaryStl(bytes: Uint8Array, unit: 'mm' | 'm' | 'in', header: string): Uint8Array {
  const scale = unit === 'm' ? 0.001 : unit === 'in' ? 1 / MM_PER_INCH : 1;
  const raw = readStl(bytes);
  const scaled = new Float64Array(raw.length);
  for (let i = 0; i < raw.length; i++) scaled[i] = raw[i] * scale;
  const indices = Uint32Array.from({ length: raw.length / 3 }, (_, i) => i);
  return encodeBinaryStl(scaled, indices, header, { normalsFromEncodedVertices: true });
}

function extract3mfModelXml(bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  let at = view.getUint32(end + 16, true);
  const entries = view.getUint16(end + 10, true);
  for (let k = 0; k < entries; k++) {
    assert.equal(view.getUint32(at, true), 0x02014b50);
    const method = view.getUint16(at + 10, true);
    const compressed = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    const raw = bytes.subarray(dataStart, dataStart + compressed);
    if (name === '3D/3dmodel.model') {
      return new TextDecoder().decode(method === 8 ? inflateRawSync(raw) : raw);
    }
    at += 46 + nameLen + extraLen + commentLen;
  }
  return assert.fail('3D/3dmodel.model missing from 3MF archive');
}

function threeMfBounds(xml: string, objectName: string) {
  const match = [...xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)]
    .find(m => m[1].includes(`name="${objectName}"`));
  assert.ok(match, `3MF object "${objectName}" not found`);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const v of match[2].matchAll(/<vertex x="([^"]*)" y="([^"]*)" z="([^"]*)"\/>/g)) {
    const coords = [Number(v[1]), Number(v[2]), Number(v[3])];
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], coords[axis]);
      max[axis] = Math.max(max[axis], coords[axis]);
    }
  }
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] as [number, number, number] };
}

test('XCHG-01 / XCHG-08: one rich native StudioDoc qualifies target selection, unit propagation, source identity and loss reports across STEP, IGES, STL, 3MF and DXF', async () => {
  const doc = createRichQualifiedDoc();
  const docSnapshot = JSON.stringify(doc);
  const expectedRevision = revisionOf(doc);

  const evaluated = evaluateDoc(doc, 1);
  assert.ok(evaluated.ok, evaluated.ok ? '' : evaluated.error.detail);
  const placed = evaluateDoc(placedDoc(doc.instances![0]), 1);
  assert.ok(placed.ok, placed.ok ? '' : placed.error.detail);
  const [plateBody, hiddenJigBody] = evaluated.bodies;

  // --- 1. STEP: all-roots vs visible-roots target selection + assembly + bounded loss report ---
  const stepAll = exportStudioStep(doc, { name: 'interchange_849', timestamp: FIXED_TIMESTAMP, rootScope: 'all' });
  const stepVisible = exportStudioStep(doc, { name: 'interchange_849', timestamp: FIXED_TIMESTAMP, rootScope: 'visible' });

  assert.equal(stepAll.source, expectedRevision);
  assert.equal(stepVisible.source, expectedRevision);
  assert.equal(stepAll.scope.rootBodies, 2);
  assert.equal(stepAll.scope.hiddenRootBodies, 1);
  assert.equal(stepAll.scope.placedBodies, 1);
  assert.equal(stepAll.scope.occurrences, 1);
  assert.equal(stepVisible.scope.rootBodies, 1);
  assert.equal(stepVisible.scope.hiddenRootBodies, 0);
  assert.equal(stepVisible.scope.excludedHiddenRootBodies, 1);
  assert.equal(stepVisible.scope.placedBodies, 1);

  assert.ok(stepAll.text.includes(`source revision ${expectedRevision}`));
  assert.ok(stepAll.text.includes('SI_UNIT(.MILLI.,.METRE.)'));
  assert.ok(stepAll.text.includes('NEXT_ASSEMBLY_USAGE_OCCURRENCE'));
  assert.equal(stepLengthUnit(stepAll.text).name, 'millimetres');
  assert.equal(stepLengthUnit(stepAll.text).declared, true);

  const stepLossText = (stepAll.omitted ?? []).join(' ');
  for (const requiredLoss of ['feature history', 'parameters', 'Direct', 'labels', 'colours', 'PMI', 'datums']) {
    assert.ok(stepLossText.includes(requiredLoss), `STEP loss report must mention ${requiredLoss}`);
  }
  assert.deepEqual(stepAll.omittedRootDatums, [{ id: 'datum_origin', name: 'Datum A', kind: 'plane' }]);

  // Bounded STEP report receipt control (#179#issuecomment-6879203009):
  // Part.stepReport() returns exact source & omissions, and non-reporting CAD backend throws UNAVAILABLE.
  const modelPart = part('control_849', doc);
  const partStepReport = modelPart.stepReport('control_849');
  assert.equal(partStepReport.source, expectedRevision);
  assert.ok(partStepReport.omitted?.some(item => item.includes('feature history')));
  assert.ok(partStepReport.omitted?.some(item => item.includes('datums')));
  assert.throws(
    () => cadPart('kernel-only').box({ w: 2, d: 3, h: 4 }).stepReport(),
    (err: unknown) => err instanceof BarocssError && err.code === 'UNAVAILABLE',
  );
  assert.throws(
    () => new Part({ ...kernelBackend }, 'no-report', kernelBackend.empty()).stepReport(),
    (err: unknown) => err instanceof BarocssError && err.code === 'UNAVAILABLE',
  );

  // --- 2. IGES: bounded IGES report receipt control (#179#issuecomment-6879202686) ---
  const igesWithReport = directIGESReport(doc.direct!, 'interchange_849');
  assert.equal(igesWithReport.iges, directIGES(doc.direct!, 'interchange_849'));
  assert.equal(igesWithReport.report.format, 'IGES 5.3 ASCII');
  assert.equal(igesWithReport.report.lengthUnit, 'mm');
  assert.equal(igesWithReport.report.modelScale, 1);
  assert.equal(igesWithReport.report.geometryLoss, 'none');
  assert.equal(igesWithReport.report.nativeSourceIncluded, false);
  assert.equal(igesWithReport.report.solid, false);
  assert.equal(igesWithReport.report.timestampPolicy, 'fixed-20000101.000000');
  assert.equal(igesWithReport.report.geometryLossScope, 'selected-raw-curves-and-untrimmed-surfaces');
  assert.deepEqual(igesWithReport.report.unsupported, ['trimmed-faces', 'topology', 'solid-models']);
  assert.equal(igesWithReport.report.objects.length, 2);
  assert.deepEqual(igesWithReport.report.objects.map(o => o.entity), [126, 128]);
  assert.ok(igesWithReport.iges.includes('1.0,2,2HMM,'));

  const igesReadback = importIGESFile(emptyDirect(), igesWithReport.iges, 'iges_rt');
  assert.equal(igesReadback.curves, 1);
  assert.equal(igesReadback.surfaces, 1);
  assert.equal(igesReadback.report.lengthUnit, 'mm');
  assert.equal(igesReadback.report.quality.solid, false);
  assert.equal(igesReadback.report.losses.originalFullNativeIdsRecovered, false);

  // --- 3. STL: single-body target + mm / m / in unit propagation + source sidecar ---
  const stlPlateMM = stlFor(doc, plateBody.key, { segmentsPerQuarter: 16 });
  assert.ok(stlPlateMM);
  const stlPlateM = rescaleBinaryStl(stlPlateMM, 'm', 'barocss mounting-plate (m)');
  const stlPlateIn = rescaleBinaryStl(stlPlateMM, 'in', 'barocss mounting-plate (in)');

  const boundsMM = parseBinaryStlBounds(stlPlateMM);
  const boundsM = parseBinaryStlBounds(stlPlateM);
  const boundsIn = parseBinaryStlBounds(stlPlateIn);
  assert.ok(Math.abs(boundsMM.size[0] - 50.8) < 1e-4);
  assert.ok(Math.abs(boundsMM.size[1] - 30) < 1e-4);
  assert.ok(Math.abs(boundsMM.size[2] - 12) < 1e-4);
  assert.ok(Math.abs(boundsM.size[0] - 0.0508) < 1e-6);
  assert.ok(Math.abs(boundsIn.size[0] - 2.0) < 1e-5);
  assert.ok(Math.abs(boundsIn.size[1] - 30 / MM_PER_INCH) < 1e-5);
  assert.ok(Math.abs(boundsIn.size[2] - 12 / MM_PER_INCH) < 1e-5);

  // Sidecar source identity binds STL output files back to the exact StudioDoc revision.
  const stlSidecar = sourceRecord(doc, [`interchange_849-${plateBody.key}.stl`]);
  assert.equal(stlSidecar.revision, expectedRevision);
  assert.deepEqual(stlSidecar.files, [`interchange_849-${plateBody.key}.stl`]);

  // Hidden root body can also be targeted independently when explicitly requested.
  const stlHiddenMM = stlFor(doc, hiddenJigBody.key, { segmentsPerQuarter: 16 });
  assert.ok(stlHiddenMM);
  assert.ok(Math.abs(parseBinaryStlBounds(stlHiddenMM).size[0] - 20) < 1e-4);

  // --- 4. 3MF: visible bodies + placed assembly + mm / m / in embedded unit propagation ---
  const threeMfModel = threeMfModelOf(
    doc,
    [
      { doc, bodies: evaluated.bodies },
      { doc: doc.instances![0].doc, bodies: placed.bodies, name: doc.instances![0].name },
    ],
    'interchange_849',
  );
  assert.notEqual(typeof threeMfModel, 'string');
  assert.equal(typeof threeMfModel !== 'string' && threeMfModel.source, expectedRevision);
  // Visible root plate + visible placed spacer = 2 objects (Hidden Jig excluded).
  assert.equal(typeof threeMfModel !== 'string' && threeMfModel.objects.length, 2);

  const unitExpectations: Array<{ unit: ThreeMfLengthUnit; xmlUnit: string; expectedX: number }> = [
    { unit: 'mm', xmlUnit: 'millimeter', expectedX: 50.8 },
    { unit: 'm', xmlUnit: 'meter', expectedX: 0.0508 },
    { unit: 'in', xmlUnit: 'inch', expectedX: 2.0 },
  ];
  for (const { unit, xmlUnit, expectedX } of unitExpectations) {
    assert.notEqual(typeof threeMfModel, 'string');
    const written = await write3mf({ ...(threeMfModel as Exclude<typeof threeMfModel, string>), unit });
    assert.ok(!('error' in written), 'error' in written ? written.error : '');
    const xml = extract3mfModelXml(written.bytes);
    assert.match(xml, new RegExp(`<model unit="${xmlUnit}"`));
    assert.match(xml, new RegExp(`<metadata name="barocss:SourceRevision">${expectedRevision}</metadata>`));
    assert.match(xml, /name="Mounting Plate"/);
    assert.match(xml, /name="Spacer Mount \/ /);
    assert.doesNotMatch(xml, /Hidden Jig/);
    const bounds = threeMfBounds(xml, 'Mounting Plate');
    assert.ok(Math.abs(bounds.size[0] - expectedX) < 1e-4, `3MF ${unit} X size mismatch: ${bounds.size[0]} vs ${expectedX}`);
  }

  // Unsupported 3MF unit is explicitly refused.
  const bad3mf = await write3mf({
    ...(threeMfModel as Exclude<typeof threeMfModel, string>),
    unit: 'yd' as unknown as ThreeMfLengthUnit,
  });
  assert.ok('error' in bad3mf && /unsupported 3MF length unit/i.test(bad3mf.error));

  // --- 5. DXF: 2D sketch projection AC1015 (mm embedded) vs AC1009 R12 (unitless loss reported) ---
  const sketchNode = doc.nodes[0];
  assert.equal(sketchNode.kind, 'sketch');
  const dxf2000 = sketchDxf(sketchNode, doc.parameters, 'AC1015');
  const dxfR12 = sketchDxf(sketchNode, doc.parameters, 'AC1009');
  assert.equal(dxf2000.report.version, 'AC1015');
  assert.equal(dxf2000.report.r12, undefined);
  assert.ok(dxf2000.text.includes('$INSUNITS'));
  assert.equal(dxfR12.report.version, 'AC1009');
  assert.equal(dxfR12.report.r12?.unitsNotStored, true);

  // Source StudioDoc remained completely untouched across every format writer.
  assert.equal(JSON.stringify(doc), docSnapshot);
});

test('XCHG-09: corrupt and unsupported inputs across STEP, IGES, STL and mesh units fail cleanly and preserve the accepted native project', () => {
  const acceptedDoc = createRichQualifiedDoc();
  const acceptedSnapshot = JSON.stringify(acceptedDoc);

  // 1. Unsupported STEP conversion unit & SI prefix refused with typed NOT_READ.
  const badConversionStep = `ISO-10303-21;\nDATA;\n#1=(CONVERSION_BASED_UNIT('FURLONG',#2)LENGTH_UNIT()NAMED_UNIT(#3));\nENDSEC;\nEND-ISO-10303-21;`;
  assert.throws(() => stepLengthUnit(badConversionStep), err => isRefusal(err, 'NOT_READ'));
  const badSiStep = `ISO-10303-21;\nDATA;\n#1=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MEGA.,.METRE.));\nENDSEC;\nEND-ISO-10303-21;`;
  assert.throws(() => stepLengthUnit(badSiStep), err => isRefusal(err, 'NOT_READ'));

  // 2. Corrupt IGES refused with typed IGES_READ, preserving accepted direct geometry.
  assert.throws(
    () => importIGESFile(acceptedDoc.direct!, 'CORRUPT IGES PAYLOAD', 'corrupt'),
    err => isRefusal(err, 'IGES_READ'),
  );

  // Trimmed surface IGES export refused with typed IGES_EXPORT without mutating direct geometry.
  const trimmedDirect = structuredClone(acceptedDoc.direct!);
  const surfObj = trimmedDirect.objects.find(o => geometryOf(trimmedDirect, o).kind === 'surface')!;
  surfObj.trims = [{ keep: 'outside', uv: [[2.5, 8], [4.5, 8], [4.5, 10], [2.5, 10]] }];
  const trimmedSnapshot = JSON.stringify(trimmedDirect);
  assert.throws(() => directIGESReport(trimmedDirect, 'trimmed'), err => isRefusal(err, 'IGES_EXPORT'));
  assert.equal(JSON.stringify(trimmedDirect), trimmedSnapshot);

  // 3. Corrupt STL & unsupported mesh extensions / units refused with typed MESH_BREP.
  assert.throws(
    () => readMeshFile('unsupported.fbx', new TextEncoder().encode('Kaydara FBX Binary')),
    (err: unknown) => err instanceof BarocssError && err.code === 'MESH_BREP',
  );
  assert.throws(
    () => readMeshFile('empty.stl', new Uint8Array(84)),
    (err: unknown) => err instanceof BarocssError && err.code === 'MESH_BREP',
  );
  const validStl = encodeBinaryStl(
    [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10],
    [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3],
    'valid',
  );
  assert.throws(
    () => readMeshFile('truncated.stl', validStl.subarray(0, validStl.length - 10)),
    (err: unknown) => err instanceof BarocssError && err.code === 'MESH_BREP',
  );
  assert.throws(
    () => meshInMM({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }, 'yd' as unknown as 'mm'),
    (err: unknown) => err instanceof BarocssError && err.code === 'MESH_BREP',
  );

  // 4. Invalid STEP rootScope refused cleanly.
  assert.throws(
    () => exportStudioStep(acceptedDoc, { name: 'bad', rootScope: 'invalid' as unknown as 'all' }),
    err => isRefusal(err, 'VALUE'),
  );

  // Accepted native document is 100% preserved and still evaluates identically.
  assert.equal(JSON.stringify(acceptedDoc), acceptedSnapshot);
  const reeval = evaluateDoc(acceptedDoc, 2);
  assert.ok(reeval.ok);
  assert.equal(reeval.bodies.length, 2);
});
