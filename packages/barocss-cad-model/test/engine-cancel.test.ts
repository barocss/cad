import test from 'node:test';
import assert from 'node:assert/strict';
import { BarocssError, CadOperationAbortError, isAbortError } from '@barocss/cad';
import { starterDoc } from '../src/engine/doc';
import {
  evaluateDoc,
  evaluateDocAsync,
  evaluatePart,
  evaluatePartAsync,
  evaluatePreview,
  evaluatePreviewAsync,
} from '../src/engine/evaluate';
import { importStudioStepAssembly, importStudioStepAssemblyAsync } from '../src/engine/stepAssembly';

function isCadOperationBarocssAbort(error: unknown): error is CadOperationAbortError {
  return isAbortError(error)
    && error instanceof Error
    && error instanceof BarocssError
    && error instanceof CadOperationAbortError
    && error.name === 'AbortError'
    && error.code === 'ABORT_ERR';
}

test('cad-model sync and async evaluators surface CadOperationAbortError as BarocssError on AbortSignal', async () => {
  const doc = starterDoc();

  const pre = new AbortController();
  pre.abort('pre-aborted');
  assert.throws(() => evaluateDoc(doc, 1, 8, false, undefined, { signal: pre.signal }), isCadOperationBarocssAbort);
  assert.throws(() => evaluatePreview(doc, 1, 8, 'preview', undefined, undefined, { signal: pre.signal }), isCadOperationBarocssAbort);
  assert.throws(() => evaluatePart(doc, 1, 8, 'part', undefined, { signal: pre.signal }), isCadOperationBarocssAbort);
  assert.throws(() => importStudioStepAssembly('ISO-10303-21;', 'asm', { signal: pre.signal }), isCadOperationBarocssAbort);

  await assert.rejects(evaluateDocAsync(doc, 2, 8, false, undefined, { signal: pre.signal }), isCadOperationBarocssAbort);
  await assert.rejects(evaluatePreviewAsync(doc, 2, 8, 'preview', undefined, undefined, { signal: pre.signal }), isCadOperationBarocssAbort);
  await assert.rejects(evaluatePartAsync(doc, 2, 8, 'part', undefined, { signal: pre.signal }), isCadOperationBarocssAbort);
  await assert.rejects(importStudioStepAssemblyAsync('ISO-10303-21;', 'asm', { signal: pre.signal }), isCadOperationBarocssAbort);

  const mid = new AbortController();
  await assert.rejects(
    evaluateDocAsync(doc, 3, 8, false, undefined, {
      signal: mid.signal,
      onProgress: () => mid.abort('mid-flight cancel'),
    }),
    err => isCadOperationBarocssAbort(err) && /mid-flight cancel/.test(err.message),
  );
});
