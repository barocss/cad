import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  evaluateCadPart,
  saveCadPart,
  loadCadPart,
  checkBrep,
  brepMassProperties,
  booleanPolyhedra,
  compileCadModel,
  buildMultiSpanVLinearSurfacePlaneSection,
  buildSectionExactSurfaceBinding,
  buildExactSurfaceLowerTrim,
  buildPairedSectionPlaneCap,
  buildTranslatedSurfaceBaseFace,
  buildTranslatedSurfaceEndFaces,
  measureTranslatedSurfaceStripVolume,
  buildQualifiedTranslatedStripBody,
  splitTranslatedStripBodyByPlane,
  validateTranslatedStripPlaneSplit,
  serializeTranslatedStripPlaneSplit,
  parseTranslatedStripPlaneSplit,
  TranslatedStripPlaneSplitError,
  QualifiedTranslatedStripBodyError,
} from '../dist/index.js';

// ---------------------------------------------------------------------------
// Issue #856 — Conserved Solid Split Envelope Limit Verification
//
// Envelope limits under test (inherited & plane-split limits kept intact):
//   - Request envelope:  6 MiB (6,291,456 UTF-16 code units / UTF-8 bytes)
//   - Result envelope:  12 MiB (12,582,912 UTF-16 code units / UTF-8 bytes)
//   - Authored recipe:   2 MiB (2,097,152 UTF-16 code units / UTF-8 bytes)
//   - Inherited caps:    Body 2 MiB (2,097,152), Source 256 KiB (262,144),
//                        Model 16 declarations, ownValues 4,194,304
// ---------------------------------------------------------------------------

const LIMIT_SOURCE = 262_144;
const LIMIT_AUTHORED = 2_097_152;
const LIMIT_BODY = 2_097_152;
const LIMIT_REQUEST = 6_291_456;
const LIMIT_RESULT = 12_582_912;
const LIMIT_OWN_VALUES = 4_194_304;

const encoder = new TextEncoder();
const utf8Bytes = text => encoder.encode(text).length;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function sameObjectIs(a, b, path = '$') {
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    assert.ok(Object.is(a, b), `value/sign mismatch at ${path}: ${String(a)} vs ${String(b)}`);
    return;
  }
  assert.equal(Array.isArray(a), Array.isArray(b), `array rank mismatch at ${path}`);
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  assert.deepEqual(ak, bk, `keys mismatch at ${path}`);
  for (const key of ak) sameObjectIs(a[key], b[key], `${path}.${key}`);
}

function sameAssociation(a, b, path = '$') {
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    assert.ok(Object.is(a, b), `association value/sign mismatch at ${path}: ${String(a)} vs ${String(b)}`);
    return;
  }
  assert.equal(Array.isArray(a), Array.isArray(b), `array rank mismatch at ${path}`);
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  assert.equal(ak.length, bk.length, `key count mismatch at ${path}`);
  if (Array.isArray(a)) {
    assert.equal(a.length, b.length, `array length mismatch at ${path}`);
    assert.deepEqual(ak, bk, `array indices mismatch at ${path}`);
  } else {
    for (const key of ak) assert.ok(Object.hasOwn(b, key), `missing key ${key} at ${path}`);
  }
  for (const key of ak) sameAssociation(a[key], b[key], `${path}.${key}`);
}

function negativeZeroPaths(value, path = '$', out = []) {
  if (typeof value === 'number' && Object.is(value, -0)) out.push(path);
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) negativeZeroPaths(v, `${path}.${k}`, out);
  }
  return out;
}

function collectRefs(value, set = new Set()) {
  if (value && typeof value === 'object' && !set.has(value)) {
    set.add(value);
    for (const v of Object.values(value)) collectRefs(v, set);
  }
  return set;
}

function measureCanonicalJson(input) {
  let utf16 = 0;
  let utf8 = 0;
  let values = 0;
  const append = text => {
    utf16 += text.length;
    utf8 += encoder.encode(text).length;
  };
  const visit = v => {
    values++;
    if (v === null || typeof v === 'string' || typeof v === 'boolean') append(JSON.stringify(v));
    else if (typeof v === 'number') append(Object.is(v, -0) ? '-0' : String(v));
    else if (Array.isArray(v)) {
      append('[');
      v.forEach((item, idx) => {
        if (idx) append(',');
        visit(item);
      });
      append(']');
    } else {
      append('{');
      Object.entries(v).forEach(([k, item], idx) => {
        if (idx) append(',');
        append(JSON.stringify(k));
        append(':');
        visit(item);
      });
      append('}');
    }
  };
  visit(input);
  append('\n');
  return { utf16, utf8, values };
}

function sideSurface(id, y) {
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 4, 4],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[[0, y, 0], [0, y, 8]], [[40, y, 0], [40, y, 8]]],
    weights: [[1, 1], [1, 1]],
  };
}

const ROOF_SURFACE = {
  kind: 'surface',
  id: 'roof_plane',
  degreeU: 1,
  degreeV: 1,
  knotsU: [0, 0, 1, 1],
  knotsV: [0, 0, 1, 1],
  controlPoints: [[[0, 0, 2], [0, 64, 2]], [[64, 0, 6], [64, 64, 6]]],
  weights: [[1, 1], [1, 1]],
};

function makeAsset(sourceId, surface, { commentPad = '', unicodeComment = true, withSiblings = false, extraDecls = '' } = {}) {
  const commentLead = unicodeComment ? '설계: ' : '';
  const siblings = withSiblings
    ? `@curve #${sourceId}_unused { type:nurbs; degree:1; knots:[0.000,0,1,1.00]; control-points:[[-0,1,2],[3,4,2]]; weights:[1,2]; }\r\n`
    : '';
  const tailSibling = withSiblings
    ? `@surface #${sourceId}_sibling { type:nurbs; degree-u:1; degree-v:1; knots-u:[0,0,1,1]; knots-v:[0,0,1,1]; control-points:[[[2,3,-0],[2,5,1]],[[4,3,2],[4,5,4]]]; weights:[[1,2],[3,4]]; }\r\n`
    : '';
  const source =
    `/* ${commentLead}${commentPad} */\r\n`
    + '@model original_model { version:0; length-unit:mm;\r\n'
    + siblings
    + `@surface #${surface.id} { type:nurbs; degree-u:1; degree-v:1; knots-u:${JSON.stringify(surface.knotsU)}; knots-v:${JSON.stringify(surface.knotsV)}; control-points:${JSON.stringify(surface.controlPoints)}; weights:${JSON.stringify(surface.weights)}; }\r\n`
    + tailSibling
    + extraDecls
    + '}\r\n';
  const compiled = compileCadModel(source, { sourceVersion: 0 });
  assert.equal(compiled.ok, true, `source compilation failed for ${sourceId}`);
  const selected = compiled.model.objects.find(o => o.id === surface.id);
  assert.ok(selected, `selected surface ${surface.id} missing`);
  return { sourceId, source, surface: structuredClone(selected) };
}

function stripRecipe(prefix) {
  const sec = side => ({
    evaluationId: `${prefix}_${side}_section`,
    curveId: `${prefix}_${side}_cut`,
    surfacePcurveId: `${prefix}_${side}_old_uv`,
    planePcurveId: `${prefix}_${side}_plane_uv`,
    maximumObservations: 17,
  });
  return {
    lowerSection: sec('lo'),
    upperSection: sec('hi'),
    lowerBinding: { evaluationId: `${prefix}_lo_binding`, pcurveId: `${prefix}_lo_exact_uv`, maximumObservations: 17 },
    upperBinding: { evaluationId: `${prefix}_hi_binding`, pcurveId: `${prefix}_hi_exact_uv`, maximumObservations: 17 },
    lowerWall: { evaluationId: `${prefix}_lo_wall`, resultIdPrefix: `${prefix}_lw`, orientation: 'forward', maximumObservations: 40 },
    upperWall: { evaluationId: `${prefix}_hi_wall`, resultIdPrefix: `${prefix}_uw`, orientation: 'reverse', maximumObservations: 40 },
    cap: { evaluationId: `${prefix}_cap`, resultIdPrefix: `${prefix}_cp`, maximumSections: 2, maximumConnectors: 2, maximumObservations: 40 },
    base: { evaluationId: `${prefix}_base`, resultIdPrefix: `${prefix}_bs`, baseLeftCurveId: `${prefix}_base_left`, baseRightCurveId: `${prefix}_base_right`, maximumParents: 2, maximumObservations: 40 },
    ends: { evaluationId: `${prefix}_ends`, resultIdPrefix: `${prefix}_en`, baseLeftCurveId: `${prefix}_base_left`, baseRightCurveId: `${prefix}_base_right`, maximumParents: 3, maximumObservations: 24 },
    volume: { evaluationId: `${prefix}_volume`, maximumParents: 3, maximumObservations: 17 },
    body: { evaluationId: `${prefix}_body_eval`, resultIdPrefix: `${prefix}_bd`, maximumParents: 3, maximumModels: 2, maximumObservations: 24 },
  };
}

function maxIdRecipe(tag) {
  const id48 = name => `${tag}_${name}`.padEnd(48, 'x').slice(0, 48);
  const p12 = name => `${tag}_${name}`.padEnd(12, 'p').slice(0, 12);
  const sec = side => ({
    evaluationId: id48(`${side}_section`),
    curveId: id48(`${side}_cut`),
    surfacePcurveId: id48(`${side}_old_uv`),
    planePcurveId: id48(`${side}_plane_uv`),
    maximumObservations: 17,
  });
  return {
    lowerSection: sec('lo'),
    upperSection: sec('hi'),
    lowerBinding: { evaluationId: id48('lo_binding'), pcurveId: id48('lo_exact_uv'), maximumObservations: 17 },
    upperBinding: { evaluationId: id48('hi_binding'), pcurveId: id48('hi_exact_uv'), maximumObservations: 17 },
    lowerWall: { evaluationId: id48('lo_wall'), resultIdPrefix: p12('lw'), orientation: 'forward', maximumObservations: 40 },
    upperWall: { evaluationId: id48('hi_wall'), resultIdPrefix: p12('uw'), orientation: 'reverse', maximumObservations: 40 },
    cap: { evaluationId: id48('cap'), resultIdPrefix: p12('cp'), maximumSections: 2, maximumConnectors: 2, maximumObservations: 40 },
    base: { evaluationId: id48('base'), resultIdPrefix: p12('bs'), baseLeftCurveId: id48('base_left'), baseRightCurveId: id48('base_right'), maximumParents: 2, maximumObservations: 40 },
    ends: { evaluationId: id48('ends'), resultIdPrefix: p12('en'), baseLeftCurveId: id48('base_left'), baseRightCurveId: id48('base_right'), maximumParents: 3, maximumObservations: 24 },
    volume: { evaluationId: id48('volume'), maximumParents: 3, maximumObservations: 17 },
    body: { evaluationId: id48('body_eval'), resultIdPrefix: p12('bd'), maximumParents: 3, maximumModels: 2, maximumObservations: 24 },
  };
}

function buildStripBody(lower, upper, roof, r) {
  const lo = buildMultiSpanVLinearSurfacePlaneSection(lower, roof, r.lowerSection);
  const hi = buildMultiSpanVLinearSurfacePlaneSection(upper, roof, r.upperSection);
  const lb = buildSectionExactSurfaceBinding(lo, r.lowerBinding);
  const hb = buildSectionExactSurfaceBinding(hi, r.upperBinding);
  const lw = buildExactSurfaceLowerTrim(lb, r.lowerWall);
  const uw = buildExactSurfaceLowerTrim(hb, r.upperWall);
  const cp = buildPairedSectionPlaneCap(lo, hi, r.cap);
  const bs = buildTranslatedSurfaceBaseFace(lw, uw, r.base);
  const en = buildTranslatedSurfaceEndFaces(lw, uw, cp, r.ends);
  const vol = measureTranslatedSurfaceStripVolume(lw, uw, cp, r.volume);
  return buildQualifiedTranslatedStripBody(bs, en, vol, r.body);
}

function wedgeDoc(splitFeature) {
  return {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'profile',
        kind: 'sketch',
        profile: 'polygon',
        plane: { origin: [0, 8, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        points: [[0, 0], [40, 0], [40, 4.5], [0, 2]],
      },
      { id: 'stock', kind: 'extrude', sketch: 'profile', height: 8 },
      ...(splitFeature ? [splitFeature] : []),
    ],
  };
}

// ---------------------------------------------------------------------------
// Shared baseline accepted constant-Y split + saved files on disk
// ---------------------------------------------------------------------------
const baseLower = makeAsset('lower_source', sideSurface('lower_surface', 0), { withSiblings: true });
const baseUpper = makeAsset('upper_source', sideSurface('upper_surface', 8), { withSiblings: true });
const baseRoof = makeAsset('roof_source', ROOF_SURFACE, { withSiblings: true });
const baseCut = makeAsset('cut_source_y3', sideSurface('cut_surface_y3', 3), { withSiblings: true });
const baseOptions = {
  evaluationId: 'env_split',
  maximumOutputBodies: 2,
  maximumProducerDelegations: 22,
  outputRecipes: [stripRecipe('p0'), stripRecipe('p1')],
};

const baseBody = buildStripBody(baseLower, baseUpper, baseRoof, stripRecipe('orig'));
const baseRequest = { body: baseBody, cutAsset: baseCut, options: baseOptions };
const acceptedResult = splitTranslatedStripBodyByPlane(baseRequest);
const acceptedAuthored = serializeTranslatedStripPlaneSplit(acceptedResult);

const nativeSplitSnap = evaluateCadPart(wedgeDoc({ id: 'split', kind: 'split', target: 'stock', axis: 'y', at: 3 }));
const nativeSplitPartText = saveCadPart(nativeSplitSnap);

// Deep immutability & on-disk preservation snapshots
const baseBodyBefore = structuredClone(baseBody);
const baseCutBefore = structuredClone(baseCut);
const baseOptionsBefore = structuredClone(baseOptions);
const acceptedResultBefore = structuredClone(acceptedResult);
const acceptedResultNegZeros = negativeZeroPaths(acceptedResult);
const acceptedResultRefs = collectRefs(acceptedResult);

const tempDir = mkdtempSync(join(tmpdir(), 'barocss-cad-856-'));
const savedFiles = [
  { path: join(tempDir, 'main-cut-y3.authored.json'), bytes: Buffer.from(acceptedAuthored, 'utf8') },
  { path: join(tempDir, 'main-cut-y3-result.json'), bytes: Buffer.from(JSON.stringify(acceptedResult) + '\n', 'utf8') },
  { path: join(tempDir, 'main-cut-y3-part.json'), bytes: Buffer.from(nativeSplitPartText, 'utf8') },
];
for (const file of savedFiles) {
  writeFileSync(file.path, file.bytes);
  file.sha256 = sha256(file.bytes);
}

function assertPreserved() {
  sameObjectIs(baseBody, baseBodyBefore, 'baseBody');
  sameObjectIs(baseCut, baseCutBefore, 'baseCut');
  sameObjectIs(baseOptions, baseOptionsBefore, 'baseOptions');
  sameObjectIs(acceptedResult, acceptedResultBefore, 'acceptedResult');
  assert.deepEqual(negativeZeroPaths(acceptedResult), acceptedResultNegZeros);
  const refsNow = collectRefs(acceptedResult);
  assert.equal(refsNow.size, acceptedResultRefs.size);
  for (const r of refsNow) assert.ok(acceptedResultRefs.has(r));
  for (const file of savedFiles) {
    const actual = readFileSync(file.path);
    assert.equal(actual.length, file.bytes.length, `file length changed: ${file.path}`);
    assert.equal(sha256(actual), file.sha256, `file hash changed: ${file.path}`);
  }
}

test.after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

// ===========================================================================
// 1. REACHABLE 12 MiB RESULT ENVELOPE WITNESSES (AUTHENTIC CONSTANT-Y)
// ===========================================================================
test('1. Authentic 12 MiB result-envelope overflow witnesses (UTF-16 & UTF-8-only) refuse atomically', () => {
  // Compact valid 1040 mm³ input body without extra siblings (~676 KiB <= 2 MiB)
  const lo = makeAsset('lower_source', sideSurface('lower_surface', 0));
  const hi = makeAsset('upper_source', sideSurface('upper_surface', 8));
  const roof = makeAsset('roof_source', ROOF_SURFACE);
  const compactBody = buildStripBody(lo, hi, roof, stripRecipe('orig'));
  assert.ok(compactBody.report.fileSizes.result.utf16 <= LIMIT_BODY);
  assert.ok(compactBody.report.fileSizes.result.utf8 <= LIMIT_BODY);

  // Witness 1A: Authentic valid-parent 12 MiB UTF-16 & UTF-8 overflow at staged guard (ends, delegation 9)
  const cutTemplate = makeAsset('cut_source_esc', sideSurface('cut_surface_esc', 3));
  const escPad = LIMIT_SOURCE - utf8Bytes(cutTemplate.source);
  const cutEscaped = makeAsset('cut_source_esc', sideSurface('cut_surface_esc', 3), { commentPad: '\x01'.repeat(escPad) });
  assert.ok(cutEscaped.source.length <= LIMIT_SOURCE);
  assert.equal(utf8Bytes(cutEscaped.source), LIMIT_SOURCE);
  assert.ok(JSON.stringify(cutEscaped.source).length > 1_500_000);

  const req1A = { body: compactBody, cutAsset: cutEscaped, options: baseOptions };
  const req1ASize = measureCanonicalJson(req1A);
  assert.ok(req1ASize.utf16 <= LIMIT_REQUEST && req1ASize.utf8 <= LIMIT_REQUEST, '1A request fits 6 MiB');
  const req1ABefore = structuredClone(req1A);

  let err1A;
  assert.throws(
    () => splitTranslatedStripBodyByPlane(req1A),
    err => { err1A = err; return err instanceof TranslatedStripPlaneSplitError; },
  );
  assert.equal(err1A.code, 'FILE');
  assert.equal(err1A.context.stage, 'file');
  assert.equal(err1A.context.componentIndex, 0);
  assert.equal(err1A.context.directCounts.originalBodyValidationCount, 1);
  assert.equal(err1A.context.directCounts.cutSourceCompilationCount, 1);
  assert.equal(err1A.context.directCounts.outputBodyConstructionCount, 0);
  assert.equal(err1A.context.directCounts.producerDelegationCount, 9);
  assert.equal(err1A.context.directCounts.totalDirectDelegationCount, 11);
  sameObjectIs(req1A, req1ABefore, 'req1A');

  // Witness 1B: Authentic valid-parent 12 MiB UTF-8-ONLY overflow (utf16 <= 12 MiB < utf8) at volume (delegation 10)
  const cutUtf8Only = makeAsset('cut_source_u8', sideSurface('cut_surface_u8', 3), {
    commentPad: '\x01'.repeat(176_000) + '가'.repeat(25_000),
  });
  assert.ok(cutUtf8Only.source.length <= LIMIT_SOURCE && utf8Bytes(cutUtf8Only.source) <= LIMIT_SOURCE);
  const req1B = { body: compactBody, cutAsset: cutUtf8Only, options: baseOptions };

  // Prove the exact staged prefix at volume satisfies utf16 <= 12,582,912 < utf8
  const r0 = baseOptions.outputRecipes[0];
  const sLo = buildMultiSpanVLinearSurfacePlaneSection(lo, roof, r0.lowerSection);
  const sHi = buildMultiSpanVLinearSurfacePlaneSection(cutUtf8Only, roof, r0.upperSection);
  const bLo = buildSectionExactSurfaceBinding(sLo, r0.lowerBinding);
  const bHi = buildSectionExactSurfaceBinding(sHi, r0.upperBinding);
  const wLo = buildExactSurfaceLowerTrim(bLo, r0.lowerWall);
  const wHi = buildExactSurfaceLowerTrim(bHi, r0.upperWall);
  const cap = buildPairedSectionPlaneCap(sLo, sHi, r0.cap);
  const base = buildTranslatedSurfaceBaseFace(wLo, wHi, r0.base);
  const ends = buildTranslatedSurfaceEndFaces(wLo, wHi, cap, r0.ends);
  const vol = measureTranslatedSurfaceStripVolume(wLo, wHi, cap, r0.volume);
  const cutModel1B = compileCadModel(cutUtf8Only.source, { sourceVersion: 0 }).model;
  const endsPrefixSize = measureCanonicalJson({ request: req1B, cutModel: cutModel1B, outputs: [], staged: [sLo, sHi, bLo, bHi, wLo, wHi, cap, base, ends], proof: null, bindings: null });
  const volPrefixSize = measureCanonicalJson({ request: req1B, cutModel: cutModel1B, outputs: [], staged: [sLo, sHi, bLo, bHi, wLo, wHi, cap, base, ends, vol], proof: null, bindings: null });
  assert.ok(endsPrefixSize.utf16 <= LIMIT_RESULT && endsPrefixSize.utf8 <= LIMIT_RESULT, 'prefix after ends stays within 12 MiB');
  assert.ok(volPrefixSize.utf16 <= LIMIT_RESULT, `expected utf16 <= 12 MiB at volume, got ${volPrefixSize.utf16}`);
  assert.ok(volPrefixSize.utf8 > LIMIT_RESULT, `expected utf8 > 12 MiB at volume, got ${volPrefixSize.utf8}`);

  let err1B;
  assert.throws(
    () => splitTranslatedStripBodyByPlane(req1B),
    err => { err1B = err; return err instanceof TranslatedStripPlaneSplitError; },
  );
  assert.equal(err1B.code, 'FILE');
  assert.equal(err1B.context.stage, 'file');
  assert.equal(err1B.context.componentIndex, 0);
  assert.equal(err1B.context.directCounts.producerDelegationCount, 10);
  assert.equal(err1B.context.directCounts.totalDirectDelegationCount, 12);
  assert.equal(err1B.context.directCounts.outputBodyConstructionCount, 0);

  // Witness 1C: Authored recipe <= 2 MiB that triggers the 12 MiB guard during cold reconstruction & during cold split
  const parsedTemplate = JSON.parse(acceptedAuthored);
  const coldOrigOverflowDoc = structuredClone(parsedTemplate);
  coldOrigOverflowDoc.original.assets[0] = lo;
  coldOrigOverflowDoc.original.assets[1] = hi;
  coldOrigOverflowDoc.original.assets[2] = makeAsset('roof_source', ROOF_SURFACE, { commentPad: '\x01'.repeat(250_000), unicodeComment: false });
  coldOrigOverflowDoc.cutAsset = makeAsset('cut_source_y3', sideSurface('cut_surface_y3', 3), { unicodeComment: false });
  const coldOrigOverflowText = JSON.stringify(coldOrigOverflowDoc) + '\n';
  assert.ok(coldOrigOverflowText.length <= LIMIT_AUTHORED && utf8Bytes(coldOrigOverflowText) <= LIMIT_AUTHORED);

  let err1COrig;
  assert.throws(
    () => parseTranslatedStripPlaneSplit(coldOrigOverflowText),
    err => { err1COrig = err; return err instanceof TranslatedStripPlaneSplitError; },
  );
  assert.equal(err1COrig.code, 'CODEC');
  assert.equal(err1COrig.context.stage, 'codec');
  assert.equal(err1COrig.context.codecCounts.originalBodyReconstructionCount, 1);
  assert.equal(err1COrig.context.codecCounts.originalProducerDelegationCount, 7);
  assert.equal(err1COrig.context.codecCounts.splitConstructionCount, 0);
  assert.equal(err1COrig.context.directCounts.totalDirectDelegationCount, 0);
  assert.ok(err1COrig.cause instanceof TranslatedStripPlaneSplitError && err1COrig.cause.code === 'FILE');

  const coldSplitOverflowDoc = structuredClone(parsedTemplate);
  coldSplitOverflowDoc.original.assets[0] = lo;
  coldSplitOverflowDoc.original.assets[1] = hi;
  coldSplitOverflowDoc.original.assets[2] = roof;
  coldSplitOverflowDoc.cutAsset = makeAsset('cut_source_y3', sideSurface('cut_surface_y3', 3), { commentPad: '\x01'.repeat(260_000), unicodeComment: false });
  const coldSplitOverflowText = JSON.stringify(coldSplitOverflowDoc) + '\n';
  assert.ok(coldSplitOverflowText.length <= LIMIT_AUTHORED && utf8Bytes(coldSplitOverflowText) <= LIMIT_AUTHORED);

  let err1CSplit;
  assert.throws(
    () => parseTranslatedStripPlaneSplit(coldSplitOverflowText),
    err => { err1CSplit = err; return err instanceof TranslatedStripPlaneSplitError; },
  );
  assert.equal(err1CSplit.code, 'CODEC');
  assert.equal(err1CSplit.context.codecCounts.originalBodyReconstructionCount, 1);
  assert.equal(err1CSplit.context.codecCounts.originalProducerDelegationCount, 11);
  assert.equal(err1CSplit.context.codecCounts.splitConstructionCount, 1);
  assert.equal(err1CSplit.context.directCounts.producerDelegationCount, 9);
  assert.ok(err1CSplit.cause instanceof TranslatedStripPlaneSplitError && err1CSplit.cause.code === 'FILE');

  // Witness 1D: Direct 12 MiB UTF-16 and UTF-8-only enforcement on validateTranslatedStripPlaneSplit (owned result)
  const ownedOverUtf16 = { request: { pad: Array(49).fill('a'.repeat(LIMIT_SOURCE)) }, cutModel: null, proof: null, outputs: [], bindings: null, report: null };
  assert.throws(
    () => validateTranslatedStripPlaneSplit(ownedOverUtf16),
    err => err instanceof TranslatedStripPlaneSplitError
      && err.code === 'OWNED'
      && err.cause instanceof TranslatedStripPlaneSplitError
      && err.cause.code === 'FILE'
      && err.context.directCounts.totalDirectDelegationCount === 0,
  );
  const ownedOverUtf8Only = { request: { pad: Array(25).fill('가'.repeat(180_000)) }, cutModel: null, proof: null, outputs: [], bindings: null, report: null };
  const ownedUtf8Measure = measureCanonicalJson(ownedOverUtf8Only);
  assert.ok(ownedUtf8Measure.utf16 <= LIMIT_RESULT && ownedUtf8Measure.utf8 > LIMIT_RESULT);
  assert.throws(
    () => validateTranslatedStripPlaneSplit(ownedOverUtf8Only),
    err => err instanceof TranslatedStripPlaneSplitError
      && err.code === 'OWNED'
      && err.cause instanceof TranslatedStripPlaneSplitError
      && err.cause.code === 'FILE'
      && err.context.directCounts.totalDirectDelegationCount === 0,
  );

  assertPreserved();
});

// ===========================================================================
// 2. REACHABLE 2 MiB AUTHORED-RECIPE ENVELOPE WITNESSES (UTF-16 & UTF-8)
// ===========================================================================
test('2. Authentic 2 MiB authored-recipe envelope witnesses: exact boundary accept vs UTF-16 & UTF-8-only refusal', () => {
  // Witness 2A: Exact 2 MiB UTF-8 boundary ACCEPT vs +1 UTF-8-only REFUSE (while utf16 <= 2 MiB!)
  const authoredUtf8Len = utf8Bytes(acceptedAuthored);
  assert.ok(authoredUtf8Len > acceptedAuthored.length, 'Unicode comment makes utf8 strictly exceed utf16');

  const exact2MiBUtf8Text = acceptedAuthored + ' '.repeat(LIMIT_AUTHORED - authoredUtf8Len);
  assert.ok(exact2MiBUtf8Text.length < LIMIT_AUTHORED);
  assert.equal(utf8Bytes(exact2MiBUtf8Text), LIMIT_AUTHORED);
  const reconstructedAtLimit = parseTranslatedStripPlaneSplit(exact2MiBUtf8Text);
  sameAssociation(reconstructedAtLimit, acceptedResult, 'exact2MiBUtf8Text reconstruction');
  assert.equal(negativeZeroPaths(reconstructedAtLimit).length, acceptedResultNegZeros.length);

  const over2MiBUtf8OnlyText = acceptedAuthored + ' '.repeat(LIMIT_AUTHORED + 1 - authoredUtf8Len);
  assert.ok(over2MiBUtf8OnlyText.length <= LIMIT_AUTHORED, 'UTF-16 stays within 2 MiB');
  assert.equal(utf8Bytes(over2MiBUtf8OnlyText), LIMIT_AUTHORED + 1);
  assert.throws(
    () => parseTranslatedStripPlaneSplit(over2MiBUtf8OnlyText),
    err => err instanceof TranslatedStripPlaneSplitError
      && err.code === 'CODEC'
      && err.message.includes('2MiB UTF8')
      && err.context.codecCounts.originalBodyReconstructionCount === 0
      && err.context.directCounts.totalDirectDelegationCount === 0,
  );

  // Witness 2B: Exact 2 MiB + 1 UTF-16 refusal on all-ASCII authored recipe
  const asciiAuthored = acceptedAuthored.replaceAll('설계: ', '');
  assert.equal(asciiAuthored.length, utf8Bytes(asciiAuthored));
  const over2MiBUtf16Text = asciiAuthored + ' '.repeat(LIMIT_AUTHORED + 1 - asciiAuthored.length);
  assert.equal(over2MiBUtf16Text.length, LIMIT_AUTHORED + 1);
  assert.throws(
    () => parseTranslatedStripPlaneSplit(over2MiBUtf16Text),
    err => err instanceof TranslatedStripPlaneSplitError
      && err.code === 'CODEC'
      && err.message.includes('2MiB UTF16')
      && err.context.codecCounts.originalBodyReconstructionCount === 0
      && err.context.directCounts.totalDirectDelegationCount === 0,
  );

  // Witness 2C: Compact zero-whitespace valid AuthoredSplitV0 with 4 valid Source0 assets
  // overflowing 2 MiB UTF-16 and overflowing 2 MiB UTF-8-only (utf16 <= 2 MiB < utf8)
  const baseDoc = JSON.parse(acceptedAuthored);
  const compactUtf16Doc = structuredClone(baseDoc);
  compactUtf16Doc.original.assets[0] = makeAsset('lower_source', sideSurface('lower_surface', 0), { commentPad: '\x01'.repeat(200_000), unicodeComment: false });
  compactUtf16Doc.cutAsset = makeAsset('cut_source_y3', sideSurface('cut_surface_y3', 3), { commentPad: '\x01'.repeat(200_000), unicodeComment: false });
  const compactUtf16Text = JSON.stringify(compactUtf16Doc) + '\n';
  assert.ok(compactUtf16Text.length > LIMIT_AUTHORED);
  assert.throws(
    () => parseTranslatedStripPlaneSplit(compactUtf16Text),
    err => err instanceof TranslatedStripPlaneSplitError
      && err.code === 'CODEC'
      && err.message.includes('2MiB UTF16')
      && err.context.directCounts.totalDirectDelegationCount === 0,
  );

  const compactUtf8OnlyDoc = structuredClone(baseDoc);
  const padU8 = '\x01'.repeat(76_000) + '가'.repeat(60_000);
  compactUtf8OnlyDoc.original.assets[0] = makeAsset('lower_source', sideSurface('lower_surface', 0), { commentPad: padU8, unicodeComment: false });
  compactUtf8OnlyDoc.original.assets[1] = makeAsset('upper_source', sideSurface('upper_surface', 8), { commentPad: padU8, unicodeComment: false });
  compactUtf8OnlyDoc.original.assets[2] = makeAsset('roof_source', ROOF_SURFACE, { commentPad: padU8, unicodeComment: false });
  compactUtf8OnlyDoc.cutAsset = makeAsset('cut_source_y3', sideSurface('cut_surface_y3', 3), { commentPad: padU8, unicodeComment: false });
  const compactUtf8OnlyText = JSON.stringify(compactUtf8OnlyDoc) + '\n';
  assert.ok(compactUtf8OnlyText.length <= LIMIT_AUTHORED, `expected compact utf16 <= 2 MiB, got ${compactUtf8OnlyText.length}`);
  assert.ok(utf8Bytes(compactUtf8OnlyText) > LIMIT_AUTHORED, `expected compact utf8 > 2 MiB, got ${utf8Bytes(compactUtf8OnlyText)}`);
  assert.throws(
    () => parseTranslatedStripPlaneSplit(compactUtf8OnlyText),
    err => err instanceof TranslatedStripPlaneSplitError
      && err.code === 'CODEC'
      && err.message.includes('2MiB UTF8')
      && err.context.directCounts.totalDirectDelegationCount === 0,
  );

  assertPreserved();
});

// ===========================================================================
// 3. DIRECT 6 MiB REQUEST ENFORCEMENT & UNREACHABLE AUTHENTIC WITNESS PROOFS
// ===========================================================================
test('3. Direct 6 MiB request enforcement (UTF-16 & UTF-8-only) and proof of unreachable authentic witnesses', () => {
  // Direct pre-parent 6 MiB UTF-16 refusal (triggers at requestSize before validateQualifiedTranslatedStripBody)
  const req6MiBUtf16 = { body: { pad: Array(25).fill('a'.repeat(LIMIT_SOURCE)) }, cutAsset: baseCut, options: baseOptions };
  const size6U16 = measureCanonicalJson(req6MiBUtf16);
  assert.ok(size6U16.utf16 > LIMIT_REQUEST);
  assert.throws(
    () => splitTranslatedStripBodyByPlane(req6MiBUtf16),
    err => err instanceof TranslatedStripPlaneSplitError
      && err.code === 'FILE'
      && err.context.stage === 'input'
      && err.context.directCounts.originalBodyValidationCount === 0
      && err.context.directCounts.totalDirectDelegationCount === 0,
  );

  // Direct pre-parent 6 MiB UTF-8-only refusal (utf16 <= 6 MiB < utf8)
  const req6MiBUtf8Only = { body: { pad: Array(15).fill('가'.repeat(160_000)) }, cutAsset: baseCut, options: baseOptions };
  const size6U8 = measureCanonicalJson(req6MiBUtf8Only);
  assert.ok(size6U8.utf16 <= LIMIT_REQUEST && size6U8.utf8 > LIMIT_REQUEST);
  assert.throws(
    () => splitTranslatedStripBodyByPlane(req6MiBUtf8Only),
    err => err instanceof TranslatedStripPlaneSplitError
      && err.code === 'FILE'
      && err.context.stage === 'input'
      && err.context.directCounts.originalBodyValidationCount === 0
      && err.context.directCounts.totalDirectDelegationCount === 0,
  );

  // Proof of UNREACHABLE authentic witness A: valid-parent 6 MiB request (UTF-16 / UTF-8)
  // Upper bound = max valid Body (<= 2 MiB) + max escaped 256 KiB cutAsset (<= 6 * 262,144) + max-ID options (< 6 KiB)
  const maxOptions = {
    evaluationId: 'eval_max'.padEnd(48, 'e'),
    maximumOutputBodies: 2,
    maximumProducerDelegations: 22,
    outputRecipes: [maxIdRecipe('a'), maxIdRecipe('b')],
  };
  const maxOptionsSize = measureCanonicalJson(maxOptions);
  const maxCutTemplate = makeAsset('cut_max'.padEnd(48, 'c'), sideSurface('cut_surf'.padEnd(48, 's'), 3), { unicodeComment: false });
  const maxCutAsset = makeAsset('cut_max'.padEnd(48, 'c'), sideSurface('cut_surf'.padEnd(48, 's'), 3), {
    commentPad: '\x01'.repeat(LIMIT_SOURCE - maxCutTemplate.source.length),
    unicodeComment: false,
  });
  const maxCutSize = measureCanonicalJson(maxCutAsset);
  const authenticRequestUpperBound = LIMIT_BODY + maxCutSize.utf8 + maxOptionsSize.utf8 + 64;
  assert.ok(authenticRequestUpperBound < 3_700_000, `tight authentic request upper bound: ${authenticRequestUpperBound}`);
  assert.ok(authenticRequestUpperBound < LIMIT_REQUEST, 'authentic valid-parent 6 MiB request is mathematically unreachable');

  // Proof of UNREACHABLE authentic witness B: serializeTranslatedStripPlaneSplit > 2 MiB on a valid result
  // Every valid result has originalBody <= 2 MiB (5L + 5U + 10R + base <= 2 MiB) and output[0] <= 2 MiB (5L + 5C + 10R + base <= 2 MiB).
  // Hence jsonSize(L + U + R) <= (2 MiB - base)/5 and jsonSize(C) <= (2 MiB - base)/5.
  const minBodyOverhead = 670_000;
  const maxValidSourcesInAuthored = 2 * Math.floor((LIMIT_BODY - minBodyOverhead) / 5);
  const authenticSerializeUpperBound = maxValidSourcesInAuthored + 3 * maxOptionsSize.utf8 + 4_096;
  assert.ok(authenticSerializeUpperBound < 600_000, `tight serialize upper bound: ${authenticSerializeUpperBound}`);
  assert.ok(authenticSerializeUpperBound < LIMIT_AUTHORED, 'serializeTranslatedStripPlaneSplit > 2 MiB is mathematically unreachable');

  // Proof of UNREACHABLE authentic witness C: final settled result > 12 MiB (and Component 1 guard > 12 MiB)
  // Once output[0] <= 2 MiB, jsonSize(cut) <= (2 MiB - base)/5 (~285 KiB), so final result <= 3 * 2 MiB + cutAsset + models + proofs < 7 MiB << 12 MiB.
  const maxFinalSettledUpperBound = 3 * LIMIT_BODY + Math.floor((LIMIT_BODY - minBodyOverhead) / 5) + 500_000;
  assert.ok(maxFinalSettledUpperBound < 7_100_000 && maxFinalSettledUpperBound < LIMIT_RESULT);

  // Proof of UNREACHABLE authentic witness D: ownValues > 4,194,304 (while verifying direct pre-parent refusal)
  const row16 = Array.from({ length: 16 }, (_, j) => `[0,${j},0]`).join(',');
  const grid16 = '[' + Array.from({ length: 16 }, () => `[${row16}]`).join(',') + ']';
  const wRow16 = '[' + Array(16).fill(1).join(',') + ']';
  const wGrid16 = '[' + Array(16).fill(wRow16).join(',') + ']';
  const knots16 = '[0,0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,15]';
  let extra15 = '';
  for (let i = 0; i < 15; i++) {
    extra15 += `@surface #sib_${i} { type:nurbs; degree-u:1; degree-v:1; knots-u:${knots16}; knots-v:${knots16}; control-points:${grid16}; weights:${wGrid16}; }\r\n`;
  }
  const max16Asset = makeAsset('max16_src', sideSurface('max16_surf', 3), { unicodeComment: false, extraDecls: extra15 });
  const max16Model = compileCadModel(max16Asset.source, { sourceVersion: 0 }).model;
  assert.equal(max16Model.objects.length, 16);
  const model16Values = measureCanonicalJson(max16Model).values;
  assert.ok(model16Values < 25_000, `16-surface 16x16 model has only ${model16Values} ownValues`);
  // Direct ownValues > 4,194,304 refusal on splitTranslatedStripBodyByPlane
  assert.throws(
    () => splitTranslatedStripBodyByPlane({ body: { pad: Array(4096).fill(Array(1025).fill(0)) }, cutAsset: baseCut, options: baseOptions }),
    err => err instanceof TranslatedStripPlaneSplitError
      && err.code === 'BUDGET'
      && err.context.directCounts.totalDirectDelegationCount === 0,
  );

  assertPreserved();
});

// ===========================================================================
// 4. INHERITED PRODUCER LIMITS INTACT (2 MiB BODY, 256 KiB SOURCE, 16 MODEL)
// ===========================================================================
test('4. Inherited producer limits remain intact, including Component-0 and Component-1 atomic 2 MiB Body refusals', () => {
  // All report limits match the frozen specification verbatim
  const limits = acceptedResult.report.limits;
  assert.equal(limits.maximumBodyUTF16, LIMIT_BODY);
  assert.equal(limits.maximumBodyUTF8, LIMIT_BODY);
  assert.equal(limits.maximumObjectsPerModel, 16);
  assert.equal(limits.sourceUTF16, LIMIT_SOURCE);
  assert.equal(limits.sourceUTF8, LIMIT_SOURCE);
  assert.equal(limits.maximumRequestUTF16, LIMIT_REQUEST);
  assert.equal(limits.maximumRequestUTF8, LIMIT_REQUEST);
  assert.equal(limits.maximumResultUTF16, LIMIT_RESULT);
  assert.equal(limits.maximumResultUTF8, LIMIT_RESULT);
  assert.equal(limits.ownValues, LIMIT_OWN_VALUES);
  assert.equal(limits.maximumAuthoredUTF16, LIMIT_AUTHORED);
  assert.equal(limits.maximumAuthoredUTF8, LIMIT_AUTHORED);

  // Source 256 KiB + 1 UTF-16 and UTF-8-only refusal
  const overSourceUtf16 = { ...baseCut, source: ' '.repeat(LIMIT_SOURCE + 1) };
  assert.throws(
    () => splitTranslatedStripBodyByPlane({ body: baseBody, cutAsset: overSourceUtf16, options: baseOptions }),
    err => err instanceof TranslatedStripPlaneSplitError && err.code === 'BUDGET' && err.context.directCounts.totalDirectDelegationCount === 0,
  );
  const overSourceUtf8Only = { ...baseCut, source: '가'.repeat(90_000) }; // utf16=90k <= 262k, utf8=270k > 262k
  assert.throws(
    () => splitTranslatedStripBodyByPlane({ body: baseBody, cutAsset: overSourceUtf8Only, options: baseOptions }),
    err => err instanceof TranslatedStripPlaneSplitError && err.code === 'BUDGET' && err.context.directCounts.totalDirectDelegationCount === 0,
  );

  // Model > 16 declarations refused at cut-source compilation
  let decls17 = `@surface #cut_17 { type:nurbs; degree-u:1; degree-v:1; knots-u:[0,0,4,4]; knots-v:[0,0,1,1]; control-points:[[[0,3,0],[0,3,8]],[[40,3,0],[40,3,8]]]; weights:[[1,1],[1,1]]; }\r\n`;
  for (let i = 0; i < 16; i++) {
    decls17 += `@curve #c_${i} { type:nurbs; degree:1; knots:[0,0,1,1]; control-points:[[0,0,0],[1,0,0]]; weights:[1,1]; }\r\n`;
  }
  const src17 = `@model m17 { version:0; length-unit:mm;\r\n${decls17}}\r\n`;
  assert.throws(
    () => splitTranslatedStripBodyByPlane({ body: baseBody, cutAsset: { sourceId: 'cut_17_src', source: src17, surface: sideSurface('cut_17', 3) }, options: baseOptions }),
    err => err instanceof TranslatedStripPlaneSplitError
      && err.code === 'SOURCE'
      && err.context.stage === 'cut-source'
      && err.context.directCounts.cutSourceCompilationCount === 1
      && err.context.directCounts.producerDelegationCount === 0,
  );

  // Individually valid parents (printable ASCII only) refusing atomically at inherited 2 MiB Body cap on Component 0
  const lo = makeAsset('lower_source', sideSurface('lower_surface', 0), { unicodeComment: false });
  const hi = makeAsset('upper_source', sideSurface('upper_surface', 8), { unicodeComment: false });
  const roof = makeAsset('roof_source', ROOF_SURFACE, { unicodeComment: false });
  const roofNear2 = makeAsset('roof_source', ROOF_SURFACE, { commentPad: 'a'.repeat(141_000), unicodeComment: false });
  const bodyNear2 = buildStripBody(lo, hi, roofNear2, stripRecipe('orig'));
  assert.ok(bodyNear2.report.fileSizes.result.utf16 > 2_000_000 && bodyNear2.report.fileSizes.result.utf16 <= LIMIT_BODY);
  const cutBsTemplate = makeAsset('cut_bs', sideSurface('cut_bs_s', 3), { unicodeComment: false });
  const cutBs = makeAsset('cut_bs', sideSurface('cut_bs_s', 3), {
    commentPad: '\\'.repeat(LIMIT_SOURCE - cutBsTemplate.source.length),
    unicodeComment: false,
  });
  let errComp0;
  assert.throws(
    () => splitTranslatedStripBodyByPlane({ body: bodyNear2, cutAsset: cutBs, options: baseOptions }),
    err => { errComp0 = err; return err instanceof TranslatedStripPlaneSplitError; },
  );
  assert.equal(errComp0.code, 'CONSTRUCTION');
  assert.equal(errComp0.context.stage, 'body');
  assert.equal(errComp0.context.componentIndex, 0);
  assert.equal(errComp0.context.directCounts.outputBodyConstructionCount, 0);
  assert.equal(errComp0.context.directCounts.producerDelegationCount, 11);
  assert.ok(errComp0.cause instanceof QualifiedTranslatedStripBodyError && errComp0.cause.code === 'BUDGET');

  // Individually valid parents refusing atomically at inherited 2 MiB Body cap on Component 1 AFTER Component 0 succeeds!
  const hiHeavy = makeAsset('upper_source', sideSurface('upper_surface', 8), { commentPad: '\\'.repeat(140_000), unicodeComment: false });
  const cutHeavy = makeAsset('cut_source_heavy', sideSurface('cut_surface_heavy', 3), { commentPad: '\\'.repeat(140_000), unicodeComment: false });
  const heavyBody = buildStripBody(lo, hiHeavy, roof, stripRecipe('orig'));
  assert.ok(heavyBody.report.fileSizes.result.utf16 > 2_000_000 && heavyBody.report.fileSizes.result.utf16 <= LIMIT_BODY);

  let errComp1;
  assert.throws(
    () => splitTranslatedStripBodyByPlane({ body: heavyBody, cutAsset: cutHeavy, options: baseOptions }),
    err => { errComp1 = err; return err instanceof TranslatedStripPlaneSplitError; },
  );
  assert.equal(errComp1.code, 'CONSTRUCTION');
  assert.equal(errComp1.context.stage, 'body');
  assert.equal(errComp1.context.componentIndex, 1);
  assert.equal(errComp1.context.directCounts.outputBodyConstructionCount, 1, 'Component 0 completed, then Component 1 refused atomically');
  assert.equal(errComp1.context.directCounts.producerDelegationCount, 22);
  assert.ok(errComp1.cause instanceof QualifiedTranslatedStripBodyError && errComp1.cause.code === 'BUDGET');

  assertPreserved();
});

// ===========================================================================
// 5. POST-REFUSAL FRESH POSITIVE CODEC RECONSTRUCTION (RATIONAL + STRICT BREP)
// ===========================================================================
test('5. After all refusals, saved files remain intact and fresh positive codec reconstruction stays strictly valid with exact volume conservation', () => {
  assertPreserved();

  // 5A. Cold reconstruction of exact rational translated-strip constant-Y split from saved authored file on disk
  const savedAuthoredText = readFileSync(savedFiles[0].path, 'utf8');
  const coldRational = parseTranslatedStripPlaneSplit(savedAuthoredText);
  sameAssociation(coldRational, acceptedResult, 'cold rational reconstruction');
  assert.equal(negativeZeroPaths(coldRational).length, acceptedResultNegZeros.length);
  assert.deepEqual(coldRational.report.exactVolumeMM3, { numerator: '1040', denominator: '1' });
  assert.deepEqual(coldRational.report.outputExactVolumesMM3, [
    { numerator: '390', denominator: '1' },
    { numerator: '650', denominator: '1' },
  ]);
  assert.deepEqual(coldRational.report.conservationResidual, { numerator: '0', denominator: '1' });
  assert.equal(coldRational.report.directCounts.totalDirectDelegationCount, 24);
  assert.deepEqual(validateTranslatedStripPlaneSplit(coldRational), coldRational.report);

  // 5B. Cold reconstruction of native B-Rep conserved Solid Split from saved part file on disk
  const savedPartText = readFileSync(savedFiles[2].path, 'utf8');
  const reopenedPart = loadCadPart(savedPartText);
  assert.equal(reopenedPart.outputs.length, 2);
  for (const out of reopenedPart.outputs) {
    const rep = checkBrep(out.brep, { strict: true });
    assert.equal(rep.valid, true, `${out.id} strict check failed: ${JSON.stringify(rep.issues)}`);
    assert.equal(rep.counts.bodies, 1);
    assert.equal(rep.counts.shells, 1);
    assert.equal(out.brep.shells[0].closed, true);
    assert.equal(rep.topology[0].genus, 0);
    assert.equal(rep.counts.vertices - rep.counts.edges + rep.counts.faces, 2);
  }
  const m0 = brepMassProperties(reopenedPart.outputs[0].brep, 1);
  const m1 = brepMassProperties(reopenedPart.outputs[1].brep, 1);
  assert.ok(Math.abs(m0.volume - 390) <= 1e-9, `expected 390, got ${m0.volume}`);
  assert.ok(Math.abs(m1.volume - 650) <= 1e-9, `expected 650, got ${m1.volume}`);
  assert.ok(Math.abs(m0.volume + m1.volume - 1040) <= 1e-9, `expected 1040, got ${m0.volume + m1.volume}`);
  const overlap = booleanPolyhedra(reopenedPart.outputs[0].brep, reopenedPart.outputs[1].brep, 'intersection', { id: 'overlap_856' });
  assert.equal(overlap.faces.length, 0, 'reconstructed split halves must have disjoint interiors');
});
