import test from 'node:test';
import assert from 'node:assert/strict';
import * as cad from '../dist/index.js';
import { BarocssError as FacadeError } from '../dist/api/index.js';
import { KernelError } from '../dist/core/barocss-error.js';

test('R7.3a: every error class the kernel exports is a BarocssError, the facade\'s class the same one', () => {
  assert.equal(FacadeError, cad.BarocssError);
  const classes = Object.entries(cad).filter(([name, v]) => typeof v === 'function' && /Error$/.test(name) && v.prototype instanceof Error);
  assert.ok(classes.length > 90, `${classes.length} error classes`); // (100 after R7.3d retired the legacy files' classes)
  for (const [name, C] of classes) assert.ok(C === cad.BarocssError || C.prototype instanceof cad.BarocssError, `${name} is a BarocssError`);
});

test('R7.3a batch 1: a kernel error keeps its name, code, message and cause as written before', () => {
  const e = new cad.CadPartError('GEOMETRY', 'n3', 'the result is not a manifold solid');
  assert.ok(e instanceof cad.BarocssError && e instanceof Error);
  assert.equal(e.name, 'CadPartError'); assert.equal(e.code, 'GEOMETRY'); assert.equal(e.feature, 'n3');
  assert.equal(e.message, 'n3: the result is not a manifold solid');
  assert.match(e.stack.split('\n')[0], /^CadPartError: n3: the result is not a manifold solid$/);
  const inner = new Error('inner'), b = new cad.BrepError('TOPOLOGY', 'open shell');
  assert.equal(b.message, 'B-rep: open shell'); assert.equal(b.name, 'BrepError');
  const k = new KernelError('text', { cause: inner });
  assert.equal(k.cause, inner); assert.equal(k.name, 'Error'); assert.equal(k.message, 'text');
  assert.equal(Object.hasOwn(new KernelError('text'), 'cause'), false);
  // (A class that had no code takes one named for it; ComputeJobCancelledError carries ABORT_ERR.)
  const cancelled = new cad.ComputeJobCancelledError(42);
  assert.ok(cancelled instanceof cad.BarocssError && cancelled instanceof KernelError);
  assert.equal(cancelled.name, 'ComputeJobCancelledError');
  assert.equal(cancelled.code, 'ABORT_ERR');
  assert.equal(cancelled.jobId, 42);
  assert.equal(cancelled.message, 'Compute job #42 was cancelled');
  // (A refusal thrown by the part model is caught as one.)
  assert.throws(() => cad.evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [{ id: 'a', kind: 'extrude', sketch: 'nope', height: 1 }] }),
    x => x instanceof cad.BarocssError && x.name === 'CadPartError' && x.code === 'REFERENCE' && x.message === 'a: sketch: no earlier feature nope');
});

test('CadOperationAbortError extends BarocssError while preserving AbortError identity and code', () => {
  const aborted = new cad.CadOperationAbortError('user cancelled');
  assert.ok(aborted instanceof cad.CadOperationAbortError);
  assert.ok(aborted instanceof KernelError);
  assert.ok(aborted instanceof cad.BarocssError);
  assert.ok(aborted instanceof FacadeError);
  assert.ok(aborted instanceof Error);
  assert.equal(aborted.name, 'AbortError');
  assert.equal(aborted.code, 'ABORT_ERR');
  assert.equal(aborted.message, 'user cancelled');
  assert.match(aborted.stack.split('\n')[0], /^AbortError: user cancelled$/);
  assert.equal(cad.isAbortError(aborted), true);
  assert.equal(Object.hasOwn(aborted, 'where'), false);
  assert.equal(Object.hasOwn(aborted, 'details'), false);
  assert.equal(Object.hasOwn(aborted, 'cause'), false);
  assert.equal(new cad.CadOperationAbortError().message, 'Operation aborted');
  assert.ok(cad.CAD_ERROR_CODES.includes('ABORT_ERR'));
});

test('point cloud imports expose the shared refusal without rewriting format, name or message', () => {
  assert.throws(() => cad.parsePlyPointCloud(''), error => {
    assert.ok(error instanceof cad.PointCloudImportError && error instanceof FacadeError);
    assert.equal(error.name, 'PointCloudImportError');
    assert.equal(error.code, 'EMPTY_INPUT');
    assert.equal(error.format, 'ply');
    assert.equal(error.message, 'PLY: input is empty.');
    assert.equal(Object.hasOwn(error, 'where'), false);
    assert.equal(Object.hasOwn(error, 'details'), false);
    assert.ok(cad.CAD_ERROR_CODES.includes(error.code));
    return true;
  });
});
