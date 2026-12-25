import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BarocssError,
  BrepError,
  CadOperationAbortError,
  emptyCadPart,
  evaluateCadPart,
  exportStep,
  exportStepAssembly,
  importStep,
  importStepAssembly,
  isAbortError,
  outputOf,
  shellSolidResilient,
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

test('#5303/#5295 withOperationDeadline: budget aborts cooperative checkpoints, composes with caller cancel, tightest nested budget wins', async () => {
  const { withOperationDeadline, withOperationCancel, throwIfCancelled } = await import('../dist/core/cancel.js');
  const spin = ms => { const end = performance.now() + ms; while (performance.now() < end) { /* busy wait */ } };
  // Within budget: checkpoints pass and the value is returned.
  assert.equal(withOperationDeadline(5_000, d => { throwIfCancelled(); assert.ok(d.remainingMs() > 0); return 42; }), 42);
  // Past budget: the next checkpoint throws a typed abort, and the deadline reports expiry (not an outer cancel).
  let seen;
  assert.throws(() => withOperationDeadline(5, d => { seen = d; spin(15); throwIfCancelled(); }),
    err => isAbortError(err) && /exceeded its 5 ms budget/.test(err.message));
  assert.equal(seen.expired(), true);
  assert.equal(seen.outerAborted(), false);
  assert.equal(seen.remainingMs(), 0);
  // A caller's real abort wins over (and is distinguishable from) the budget.
  const ac = new AbortController();
  ac.abort('user cancelled');
  assert.throws(() => withOperationCancel({ signal: ac.signal }, () => withOperationDeadline(60_000, () => throwIfCancelled())),
    err => isAbortError(err) && /user cancelled/.test(err.message));
  const ac2 = new AbortController();
  assert.throws(() => withOperationCancel({ signal: ac2.signal }, () => withOperationDeadline(60_000, d => {
    ac2.abort('late cancel');
    assert.equal(d.outerAborted(), true);
    assert.equal(d.expired(), false);
    throwIfCancelled();
  })), err => isAbortError(err) && /late cancel/.test(err.message));
  // Nested: an expired outer budget still aborts inside a generous inner budget; a tight inner one aborts inside a generous outer.
  assert.throws(() => withOperationDeadline(5, () => { spin(15); withOperationDeadline(60_000, () => throwIfCancelled()); }), isAbortError);
  assert.throws(() => withOperationDeadline(60_000, outer => withOperationDeadline(5, () => { spin(15); assert.equal(outer.expired(), false); throwIfCancelled(); })), isAbortError);
  // Scope is restored afterwards: no stale deadline leaks out.
  throwIfCancelled();
  // Non-finite budget means unbounded (never expires).
  assert.equal(withOperationDeadline(Number.POSITIVE_INFINITY, d => (spin(2), d.expired())), false);
  assert.equal(withOperationDeadline(Number.NaN, d => d.expired()), false);
});

test('#5334 shellSolidResilient surfaces mid-operation AbortSignal (including Route 7 equation-curve) as AbortError, never BrepError', async () => {
  const { withOperationCancel } = await import('../dist/core/cancel.js');
  const eqDoc = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      {
        id: 's',
        kind: 'sketch',
        profile: 'equation-curve',
        mode: 'parametric',
        xExpr: '20 * cos(t)',
        yExpr: '14 * sin(t)',
        tMin: 0,
        tMax: Math.PI,
        rangeUnit: 'rad',
        samples: 24,
        close: 'chord',
      },
      { id: 'e', kind: 'extrude', sketch: 's', height: 18 },
    ],
  });
  const body = outputOf(eqDoc, 'e').brep;
  const openFaces = ['e.top', 'e.side0'];

  // Baseline: confirm this equation-curve extrusion resolves via Route 7 (prismatic-section-erode)
  // and measure total cooperative cancel-checkpoint reads across the run.
  let totalChecks = 0;
  const countingSignal = {
    get aborted() {
      totalChecks += 1;
      return false;
    },
    reason: undefined,
  };
  const baseline = withOperationCancel({ signal: countingSignal }, () =>
    shellSolidResilient(body, { thicknessMM: 2, openFaces }),
  );
  assert.equal(baseline.routeUsed, 'prismatic-section-erode');
  assert.ok(totalChecks >= 4, `expected multiple cooperative cancel checkpoints, saw ${totalChecks}`);

  // Abort mid-operation inside Route 7 (near the tail of the run where Route 7 executes)
  // and also earlier in the ladder; all must surface as AbortError, never wrapped in BrepError.
  for (const frac of [0.25, 0.75, 0.95]) {
    const triggerAt = Math.max(2, Math.floor(totalChecks * frac));
    const ac = new AbortController();
    let reads = 0;
    const midSignal = {
      get aborted() {
        reads += 1;
        if (reads === triggerAt && !ac.signal.aborted) {
          ac.abort(`mid-shell abort at check ${triggerAt}`);
        }
        return ac.signal.aborted;
      },
      get reason() {
        return ac.signal.reason;
      },
    };
    assert.throws(
      () => withOperationCancel({ signal: midSignal }, () =>
        shellSolidResilient(body, { thicknessMM: 2, openFaces }),
      ),
      err =>
        isAbortError(err)
        && err instanceof CadOperationAbortError
        && !(err instanceof BrepError)
        && err.name === 'AbortError'
        && err.code === 'ABORT_ERR'
        && err.message.includes(`mid-shell abort at check ${triggerAt}`),
    );
  }
});
