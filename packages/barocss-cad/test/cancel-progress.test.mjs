import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BarocssError,
  CadOperationAbortError,
  emptyCadPart,
  evaluateCadPart,
  exportStep,
  exportStepAssembly,
  importStep,
  importStepAssembly,
  isAbortError,
  outputOf,
  STEP_IDENTITY_PLACEMENT,
} from '../dist/index.js';

function multiFeatureDoc() {
  return {
    ...emptyCadPart(),
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'e1', kind: 'extrude', sketch: 's1', height: 20 },
      { id: 's2', kind: 'sketch', profile: 'rectangle', min: [10, 8], max: [30, 22] },
      { id: 'e2', kind: 'extrude', sketch: 's2', height: 20 },
      { id: 'cut1', kind: 'difference', target: 'e1', tool: 'e2' },
      { id: 'sh1', kind: 'shell', target: 'cut1', open: ['e1.top'], thickness: 2 },
      { id: 'fil1', kind: 'fillet', target: 'sh1', edges: ['e1.bottom|e1.side0'], radius: 1 },
    ],
  };
}

test('evaluateCadPart emits ordered progress events and aborts mid-operation via AbortSignal', () => {
  const doc = multiFeatureDoc();
  const fullProgress = [];
  const full = evaluateCadPart(doc, undefined, { onProgress: p => fullProgress.push(p) });
  assert.ok(full.outputs.length >= 1);
  assert.ok(fullProgress.some(p => p.stage === 'Boolean' || p.featureId === 'cut1'));
  assert.ok(fullProgress.some(p => p.stage === 'Fillet' || p.featureId === 'fil1'));
  assert.ok(fullProgress.some(p => p.stage === 'Shell' || p.featureId === 'sh1'));
  assert.equal(fullProgress.at(-1)?.fraction, 1);

  const ac = new AbortController();
  const seen = [];
  assert.throws(
    () => evaluateCadPart(doc, undefined, {
      signal: ac.signal,
      onProgress: p => {
        seen.push(p.featureId ?? p.stage);
        if (p.featureId === 'cut1') ac.abort('user cancelled evaluation');
      },
    }),
    err => isAbortError(err) && err instanceof BarocssError && err instanceof CadOperationAbortError && err.name === 'AbortError' && err.code === 'ABORT_ERR' && /user cancelled/.test(err.message),
  );
  assert.ok(seen.includes('cut1'));
  assert.equal(seen.includes('fil1'), false);
  assert.equal(seen.includes('sh1'), false);
});

test('evaluateCadPart aborts inside SubD feature evaluation', () => {
  const subdDoc = {
    ...emptyCadPart(),
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'e1', kind: 'extrude', sketch: 's1', height: 5 },
      {
        id: 'sd1',
        kind: 'subd',
        cage: {
          positions: [
            -5, -5, -5, 5, -5, -5, 5, 5, -5, -5, 5, -5,
            -5, -5, 5, 5, -5, 5, 5, 5, 5, -5, 5, 5,
          ],
          faces: [
            [0, 3, 2, 1],
            [4, 5, 6, 7],
            [0, 1, 5, 4],
            [1, 2, 6, 5],
            [2, 3, 7, 6],
            [3, 0, 4, 7],
          ],
        },
      },
    ],
  };
  const ac = new AbortController();
  const stages = [];
  assert.throws(
    () => evaluateCadPart(subdDoc, undefined, {
      signal: ac.signal,
      onProgress: p => {
        stages.push(p.stage);
        if (p.stage === 'SubD') ac.abort();
      },
    }),
    err => isAbortError(err) && err instanceof BarocssError && err instanceof CadOperationAbortError && err.name === 'AbortError' && err.code === 'ABORT_ERR',
  );
  assert.ok(stages.includes('SubD'));
});

test('importStep and importStepAssembly emit progress and abort mid-import on AbortSignal', () => {
  const partDoc = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
      { id: 'e1', kind: 'extrude', sketch: 's1', height: 10 },
    ],
  });
  const brep = outputOf(partDoc, 'e1').brep;
  const stepText = exportStep(brep, { name: 'box' });

  const stepProgress = [];
  const imported = importStep(stepText, { onProgress: p => stepProgress.push(p) });
  assert.ok(imported.faces.length >= 6);
  assert.ok(stepProgress.length >= 2);
  assert.equal(stepProgress.at(-1)?.fraction, 1);

  const acPart = new AbortController();
  assert.throws(
    () => importStep(stepText, {
      signal: acPart.signal,
      onProgress: p => { if (p.stage === 'Parsing STEP') acPart.abort(); },
    }),
    err => isAbortError(err) && err instanceof BarocssError && err instanceof CadOperationAbortError && err.name === 'AbortError' && err.code === 'ABORT_ERR',
  );

  const asmText = exportStepAssembly({
    rootId: 'root',
    definitions: [
      { id: 'leaf', name: 'Leaf', breps: [brep], occurrences: [] },
      { id: 'root', name: 'Root', breps: [], occurrences: [{ id: 'occ1', name: 'Leaf-1', definitionId: 'leaf', placement: STEP_IDENTITY_PLACEMENT }] },
    ],
  });
  const acAsm = new AbortController();
  const asmStages = [];
  assert.throws(
    () => importStepAssembly(asmText, {
      signal: acAsm.signal,
      onProgress: p => {
        asmStages.push(p.stage);
        if (p.stage === 'Importing STEP assembly') acAsm.abort();
      },
    }),
    err => isAbortError(err) && err instanceof BarocssError && err instanceof CadOperationAbortError && err.name === 'AbortError' && err.code === 'ABORT_ERR',
  );
  assert.ok(asmStages.includes('Importing STEP assembly'));
});
