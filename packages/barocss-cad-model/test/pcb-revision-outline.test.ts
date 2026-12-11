import assert from 'node:assert/strict';
import test from 'node:test';
import { booleanPolyhedra, brepMassProperties, evaluateCadPart, exportStepAssembly, type CadPartFeature } from '@barocss/cad';
import { brepsFor } from '../src/engine/evaluate';
import { importStudioStepAssembly } from '../src/engine/stepAssembly';
import { comparePcbRevisions } from '../src/io/pcbRevision';
import type { PcbStepManifest } from '../src/io/pcbStepCheck';

const name = 'RefBoard_PCB';
const manifest: PcbStepManifest = {
  version: 1,
  specimen: {
    id: 'notched-board', name: 'Notched reference board',
    exportSettings: {
      units: 'mm', variant: 'default', origin: '[0,0,0]', dnpFilter: 'exclude-dnp',
      substModels: 'none', includeBoardBody: true, includeComponents: false,
    },
  },
  board: {
    name, productId: name, boundsMM: { min: [0, 0, 0], max: [40, 30, 1.6] },
    mountingHoles: [], thicknessMM: 1.6, expectedVolumeMM3: 1900.8, toleranceMM: 0.02,
  },
  components: [],
};

type XY = [number, number];
function profile(x: number, width = 40): XY[] {
  return [[0, 0], [x, 0], [x, 3], [x + 4, 3], [x + 4, 0], [width, 0], [width, 30], [0, 30]];
}

function slab(sketch: CadPartFeature) {
  return evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [sketch, { id: 'slab', kind: 'extrude', sketch: sketch.id, height: 1.6 }],
  }).outputs[0].brep;
}

function exportBoard(points: XY[] | 'round', day = 1, offset: [number, number, number] = [0, 0, 0]) {
  const board = slab(points === 'round'
    ? { id: 'outline', kind: 'sketch', profile: 'circle', center: [10, 10], radius: 10 }
    : { id: 'outline', kind: 'sketch', profile: 'polygon', points });
  return exportStepAssembly({
    rootId: 'assembly',
    definitions: [
      { id: 'assembly', name: 'assembly', breps: [], occurrences: [{
        id: '1', name, definitionId: name, placement: { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset },
      }] },
      { id: name, name, breps: [board], occurrences: [] },
    ],
  }, { timestamp: `2026-12-0${day}T00:00:00`, validationProperties: false });
}

function imported(step: string) {
  const result = importStudioStepAssembly(step, 'board.step');
  assert.ok(result);
  return result.doc;
}

test('STEP notch relocation changes the mechanical outline with equal bounds and equal volume', () => {
  const currentDoc = imported(exportBoard(profile(14))), candidateDoc = imported(exportBoard(profile(22)));
  const initial = JSON.stringify(currentDoc);
  const diff = comparePcbRevisions({ currentDoc, candidateDoc, manifest, candidateManifest: manifest });
  assert.equal(diff.status, 'ready');
  assert.equal(diff.board?.outlineChanged, true);
  assert.deepEqual(diff.board.revABoundsMM, manifest.board.boundsMM);
  assert.deepEqual(diff.board.revABoundsMM, diff.board.revBBoundsMM);
  assert.ok(diff.board.outlineOverlay?.revA.some(([x, y]) => x === 14 && y === 3));
  assert.ok(diff.board.outlineOverlay?.revB.some(([x, y]) => x === 22 && y === 3));
  assert.equal(diff.holes.length, 0);
  assert.equal(diff.components.length, 0);
  assert.equal(JSON.stringify(currentDoc), initial);

  const rib = slab({ id: 'rib', kind: 'sketch', profile: 'rectangle', min: [15, 0.5], max: [17, 2.5] });
  for (const [doc, expected] of [[currentDoc, 0], [candidateDoc, 6.4]] as const) {
    const result = brepsFor(doc);
    assert.ok('breps' in result && result.breps.length === 1);
    const board = result.breps[0];
    assert.ok(Math.abs(brepMassProperties(board, 1).volume - 1900.8) < 1e-6);
    const overlap = booleanPolyhedra(board, rib, 'intersection');
    const volume = overlap.bodies.length ? brepMassProperties(overlap, 1).volume : 0;
    assert.ok(Math.abs(volume - expected) < 1e-6);
  }
});

test('STEP outline comparison uses aligned coordinates and ignores export ordering and metadata', () => {
  const a = exportBoard(profile(14));
  const currentDoc = imported(a);
  const compare = (step: string, originAlignmentOffsetMM?: [number, number, number]) => comparePcbRevisions({
    currentDoc, candidateDoc: imported(step), manifest, candidateManifest: manifest, resolution: { originAlignmentOffsetMM },
  });
  const timestamp = exportBoard(profile(14), 2);
  assert.notEqual(timestamp, a);
  assert.equal(compare(timestamp).status, 'no_changes');
  const points = profile(14);
  const rotated = [...points.slice(3), ...points.slice(0, 3)];
  const shifted = exportBoard(rotated, 2, [7, 4, 0]);
  assert.equal(compare(shifted, [-7, -4, 0]).status, 'no_changes');
  assert.equal(compare(exportBoard(profile(22), 2, [7, 4, 0]), [-7, -4, 0]).board?.outlineChanged, true);
  const reordered = timestamp.replace(/DATA;\n([\s\S]+?)\nENDSEC;/, (_, entities: string) => 'DATA;\n' + entities.split('\n').reverse().join('\n') + '\nENDSEC;');
  assert.notEqual(reordered, timestamp);
  const renamed = reordered.replace(/ADVANCED_FACE\('([^']*)'/g, "ADVANCED_FACE('other-$1'");
  assert.notEqual(renamed, reordered);
  assert.equal(compare(renamed).status, 'no_changes');
  assert.equal(compare(exportBoard(profile(14, 41))).board?.outlineChanged, true);
  assert.equal(compare(exportBoard(profile(14.01))).status, 'no_changes');
});

test('an unsupported curved exterior with equal extents gives an explicit uncertainty', () => {
  const doc = imported(exportBoard('round'));
  const diff = comparePcbRevisions({ currentDoc: doc, candidateDoc: doc, manifest });
  assert.equal(diff.status, 'ambiguous');
  assert.equal(diff.canApply, false);
  assert.ok(diff.ambiguities.some(a => a.code === 'board_outline_unverified'));
});
