import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import {
  CodeCadSyntaxError,
  codeCadToStudioDoc,
  diffCodeCadDocs,
  evaluateDoc,
  snapshotOf,
  studioDocToCodeCad,
} from '../src/engine';

describe('Zoo KCL-style Bidirectional Code-CAD <-> StudioDoc (#2192 Item 5)', () => {
  it('compiles human-readable Code-CAD DSL with parameters, expressions, booleans, holes, fillets into exact valid B-rep', () => {
    const src = `
      // Parametric Mounting Block
      param W = 80
      param D = 50
      param H = 20
      param boreR = D / 5

      const baseSketch = sketch.rectangle({ id: "n0", min: [0, 0], max: [W, D] })
      const block = extrude(baseSketch, { id: "n1", height: H })
      const bored = hole(block, { id: "n2", center: [40, 25], radius: boreR })
      const rounded = fillet(bored, { id: "n3", edges: ["n1.side0|n1.top"], radius: 2 })

      export bracket = rounded
    `;

    const doc = codeCadToStudioDoc(src);
    assert.equal(doc.parameters.W, 80);
    assert.equal(doc.parameters.boreR, 10);
    assert.equal(doc.parameterExpressions?.boreR, 'D / 5');
    assert.equal(doc.nodes.length, 4);
    assert.deepEqual(doc.outputs.bracket, { node: 3, side: 'solid' });

    const ev = evaluateDoc(doc, 1);
    assert.equal(ev.ok, true, ev.ok ? '' : ev.error);
    const brep = snapshotOf(doc).outputs[0].brep;
    assert.equal(checkBrep(brep).valid, true);

    // Exact volume: 80*50*20 - pi*10^2*20 - (1 - pi/4)*2^2*80 (single R=2 edge fillet along length 80!)
    const expectedVol = 80 * 50 * 20 - Math.PI * 100 * 20 - (1 - Math.PI / 4) * 4 * 80;
    assert.ok(Math.abs(brepMassProperties(brep, 1).volume - expectedVol) < 0.5);
  });

  it('achieves lossless idempotent round-trip (StudioDoc -> Code-CAD -> StudioDoc -> Code-CAD) with exact geometry match', () => {
    const src = `
      param L = 60
      param H = 30
      const skA = sketch.rectangle({ id: "n0", min: [0, 0], max: [L, 40] })
      const boxA = extrude(skA, { id: "n1", height: H })
      const skB = sketch.circle({ id: "n2", center: [30, 20], radius: 10 })
      const cylB = extrude(skB, { id: "n3", height: H })
      const cutPart = boolean.difference(boxA, cylB, { id: "n4" })
      export finalPart = cutPart
    `;

    const doc1 = codeCadToStudioDoc(src);
    const vol1 = brepMassProperties(snapshotOf(doc1).outputs[0].brep, 1).volume;

    // Emit canonical Code-CAD and re-parse
    const code1 = studioDocToCodeCad(doc1);
    const doc2 = codeCadToStudioDoc(code1);
    const code2 = studioDocToCodeCad(doc2);

    assert.equal(code2, code1, 'canonical Code-CAD emission must be strictly idempotent');
    const brep2 = snapshotOf(doc2).outputs[0].brep;
    assert.equal(checkBrep(brep2).valid, true);
    const vol2 = brepMassProperties(brep2, 1).volume;
    assert.ok(Math.abs(vol2 - vol1) < 1e-6, `round-trip volume mismatch ${vol2} vs ${vol1}`);
  });

  it('computes accurate semantic and unified text diffs between edited Code-CAD revisions', () => {
    const docA = codeCadToStudioDoc(`
      param W = 60
      param H = 20
      const sk = sketch.rectangle({ id: "n0", min: [0, 0], max: [W, 40] })
      const b = extrude(sk, { id: "n1", height: H })
      export body = b
    `);
    const docB = codeCadToStudioDoc(`
      param W = 95
      param H = 20
      param r = 5
      const sk = sketch.rectangle({ id: "n0", min: [0, 0], max: [W, 40] })
      const b = extrude(sk, { id: "n1", height: H })
      const h = hole(b, { id: "n2", center: [30, 20], radius: r })
      export body = h
    `);

    const diff = diffCodeCadDocs(docA, docB);
    assert.equal(diff.identical, false);
    assert.deepEqual(diff.addedParameters, ['r']);
    assert.deepEqual(diff.changedParameters, [{ name: 'W', before: 60, after: 95 }]);
    assert.deepEqual(diff.addedNodes, ['n2']);
    assert.ok(diff.unifiedLines.some(l => l.startsWith('- param W = 60')));
    assert.ok(diff.unifiedLines.some(l => l.startsWith('+ param W = 95')));
    assert.ok(diff.unifiedLines.some(l => l.includes('hole(b')));

    // #4108: 10,000-line completely changed diff must stay linear-time with bounded memory (zero OOM)
    const bigA = codeCadToStudioDoc(Array.from({ length: 10_000 }, (_, i) => `param p${i} = ${i}`).join('\n'));
    const bigB = codeCadToStudioDoc(Array.from({ length: 10_000 }, (_, i) => `param p${i} = ${i + 1}`).join('\n'));
    const t0 = performance.now();
    const bigDiff = diffCodeCadDocs(bigA, bigB);
    assert.equal(bigDiff.identical, false);
    assert.equal(bigDiff.changedParameters.length, 10_000);
    assert.equal(bigDiff.unifiedLines.filter(l => l.startsWith('- ')).length, 10_000);
    assert.equal(bigDiff.unifiedLines.filter(l => l.startsWith('+ ')).length, 10_000);
    assert.ok(performance.now() - t0 < 2000);
  });

  it('reports precise line and column diagnostics via CodeCadSyntaxError on invalid code', () => {
    assert.throws(
      () => codeCadToStudioDoc('param W = 50\nconst a = extrude(missingSketch, { height: W })'),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.line === 2 && /missingSketch/.test(err.message),
    );
    assert.throws(
      () => codeCadToStudioDoc('const x = unknownBuilder({})'),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.line === 1 && /unknownBuilder/.test(err.message),
    );
    assert.throws(
      () => codeCadToStudioDoc('param __proto__ = 1'),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.line === 1 && /Forbidden/.test(err.message),
    );
    assert.throws(
      () => codeCadToStudioDoc('const sk = sketch.rectangle({ "__proto__": 1, min: [0, 0], max: [10, 10] })'),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.line === 1 && /Forbidden/.test(err.message),
    );
    assert.throws(
      () => codeCadToStudioDoc('param bad = (10 + 20'),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.line === 1 && /Unbalanced/.test(err.message),
    );
    assert.throws(
      () => codeCadToStudioDoc('param bad = 1 ) ( 2'),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.line === 1,
    );
    const deep = `${'['.repeat(70)}1${']'.repeat(70)}`;
    assert.throws(
      () => codeCadToStudioDoc(`const sk = sketch.polygon({ points: ${deep} })`),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.line === 1 && /Maximum nesting depth/.test(err.message),
    );
    assert.throws(
      () => codeCadToStudioDoc('// BaroCSS Code-CAD v2 (units: mm)\nparam w = 10\n'),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.code === 'CODECAD_UNSUPPORTED_VERSION' && err.line === 1,
    );
    assert.throws(
      () => codeCadToStudioDoc('// BaroCSS Code-CAD v1 (units: in)\nparam w = 10\n'),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.code === 'CODECAD_UNSUPPORTED_UNIT' && err.line === 1,
    );
  });

  it('#4119: preserves render/bodies/configurations/drawing via meta({...}) and supports omit/refuse policies', () => {
    const base = codeCadToStudioDoc('param w = 50\nconst sk = sketch.rectangle({ min: [0, 0], max: [w, 20] })\nconst b = extrude(sk, { height: 10 })\nexport part = b\n');
    const styled = {
      ...base,
      render: { preset: 'studio-dark', exposure: 1.1 } as unknown as typeof base.render,
      bodies: { part: { color: '#22c55e', roughness: 0.3 } as unknown as NonNullable<typeof base.bodies>[string] },
      configurations: { compact: { w: 30 }, wide: { w: 80 } },
    };

    const code = studioDocToCodeCad(styled);
    assert.ok(code.includes('meta({'));
    const rt = codeCadToStudioDoc(code);
    assert.deepEqual(rt.render, styled.render);
    assert.deepEqual(rt.bodies, styled.bodies);
    assert.deepEqual(rt.configurations, styled.configurations);
    assert.equal(diffCodeCadDocs(styled, rt).identical, true);
    assert.equal(studioDocToCodeCad(rt), code);

    const omitted = studioDocToCodeCad(styled, { documentFields: 'omit' });
    assert.equal(omitted.includes('meta('), false);

    assert.throws(
      () => studioDocToCodeCad(styled, { documentFields: 'refuse' }),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.code === 'CODECAD_UNSUPPORTED_DOC_FIELDS',
    );
    assert.throws(
      () => codeCadToStudioDoc('meta({ "outputs": {} })\n'),
      (err: unknown) => err instanceof CodeCadSyntaxError && /core document field/.test(err.message),
    );
  });
});
