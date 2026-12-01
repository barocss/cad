import assert from 'node:assert/strict';
import test from 'node:test';
import { stripHistory } from '@barocss/cad-model/chat/proposals';
import { boundsOf } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { encodeStudioFile, readStudioFile } from '@barocss/cad-model/engine/container';
import { buildFullStudioUrl } from '../src/app/embedMode';
import {
  applyQuickFitOverrides,
  buildQuickFitShareUrl,
  cableAdapterDoc,
  parseQuickFitUrl,
  quickFitPresetById,
  serializeQuickFitParamValue,
} from '../src/app/quickFitMode';

function expectExactBounds(doc: ReturnType<typeof cableAdapterDoc>, expected: [number, number, number]) {
  const ev = evaluateDoc(doc, 0);
  assert.equal(ev.ok, true, `Expected valid evaluation, got: ${ev.ok ? '' : ev.error.detail}`);
  assert.ok(ev.bodies.length > 0, 'Expected at least one evaluated body');
  const box = boundsOf([...ev.bodies]);
  assert.ok(box, 'Expected valid bounding box');
  const dims: [number, number, number] = [
    box.max[0] - box.min[0],
    box.max[1] - box.min[1],
    box.max[2] - box.min[2],
  ];
  for (let i = 0; i < 3; i++) {
    assert.ok(
      Math.abs(dims[i] - expected[i]) <= 1e-9,
      `Expected axis ${i} dimension ${expected[i]} mm, got ${dims[i]} mm`,
    );
  }
  return { ev, dims };
}

test('#1086: serializeQuickFitParamValue preserves exact finite numbers and rejects non-finite values', () => {
  const samples = [7, 7.1234, 0.0004, 0.0000004, 1 / 3, 0, 72.125, -0.0004, Number.MIN_VALUE];
  for (const sample of samples) {
    const serialized = serializeQuickFitParamValue(sample);
    assert.notEqual(serialized, null);
    assert.equal(Number(serialized!), sample, `Value ${sample} must round-trip losslessly via ${serialized}`);
  }
  assert.equal(serializeQuickFitParamValue(-0), '0');
  assert.equal(serializeQuickFitParamValue(Number.NaN), null);
  assert.equal(serializeQuickFitParamValue(Number.POSITIVE_INFINITY), null);
  assert.equal(serializeQuickFitParamValue(Number.NEGATIVE_INFINITY), null);
  assert.equal(serializeQuickFitParamValue('7'), null);
  assert.equal(serializeQuickFitParamValue(undefined), null);
});

test('#1086: buildQuickFitShareUrl preserves exact adapter dimensions for 7, 7.1234, and 0.0004 mm', () => {
  for (const thickness of [7, 7.1234, 0.0004]) {
    const adapter = applyQuickFitOverrides(cableAdapterDoc(), { thickness });
    expectExactBounds(adapter, [72, 32, thickness]);

    const shareUrl = buildQuickFitShareUrl(
      `https://studio.barocss.dev/?mode=quickfit&preset=adapter&p.thickness=${thickness}`,
      'adapter',
      adapter.parameters,
    );
    assert.ok(shareUrl, `Named adapter must build a share URL for thickness=${thickness}`);

    const url = new URL(shareUrl);
    assert.equal(url.searchParams.get('mode'), 'quickfit');
    assert.equal(url.searchParams.get('preset'), 'adapter');
    assert.equal(url.searchParams.get('p.thickness'), String(thickness));

    const parsed = parseQuickFitUrl(url.search);
    assert.equal(parsed.active, true);
    assert.equal(parsed.preset, 'adapter');
    assert.equal(parsed.paramOverrides.thickness, thickness);
    assert.equal(parsed.paramOverrides.plate_width, 72);
    assert.equal(parsed.paramOverrides.plate_depth, 32);

    const reopened = applyQuickFitOverrides(quickFitPresetById(parsed.preset!).build(), parsed.paramOverrides);
    assert.equal(reopened.parameters.thickness, thickness);
    expectExactBounds(reopened, [72, 32, thickness]);
  }
});

test('#1086: buildFullStudioUrl (Embed Open in Studio) preserves exact named dimensions without rounding', () => {
  for (const thickness of [7.1234, 0.0004]) {
    const adapter = applyQuickFitOverrides(cableAdapterDoc(), { thickness });
    const handoffUrl = buildFullStudioUrl(
      `https://studio.barocss.dev/?embed=1&chrome=minimal&preset=adapter&p.thickness=${thickness}`,
      'adapter',
      adapter.parameters,
    );
    const url = new URL(handoffUrl);
    assert.equal(url.searchParams.get('embed'), null);
    assert.equal(url.searchParams.get('mode'), 'quickfit');
    assert.equal(url.searchParams.get('preset'), 'adapter');
    assert.equal(url.searchParams.get('p.thickness'), String(thickness));

    const parsed = parseQuickFitUrl(url.search);
    assert.equal(parsed.active, true);
    assert.equal(parsed.preset, 'adapter');
    assert.equal(parsed.paramOverrides.thickness, thickness);

    const reopened = applyQuickFitOverrides(quickFitPresetById(parsed.preset!).build(), parsed.paramOverrides);
    assert.equal(reopened.parameters.thickness, thickness);
    expectExactBounds(reopened, [72, 32, thickness]);
  }
});

test('#1086: invalid, blank, and non-finite overrides are cleanly rejected on both parse and serialize', () => {
  const parsed = parseQuickFitUrl(
    '?mode=quickfit&preset=adapter&p.thickness=&p.plate_width=%20&p.plate_depth=NaN&p.hole_a_radius=Infinity&p.hole_b_radius=-Infinity&p.bad=abc&p.=5',
  );
  assert.equal(parsed.active, true);
  assert.equal(parsed.preset, 'adapter');
  assert.deepEqual(parsed.paramOverrides, {});

  const dirtyParams = {
    plate_width: 72,
    plate_depth: 32,
    thickness: 0.0004,
    bad_nan: Number.NaN,
    bad_inf: Number.POSITIVE_INFINITY,
    bad_ninf: Number.NEGATIVE_INFINITY,
    bad_str: '12' as unknown as number,
  };
  const shareUrl = buildQuickFitShareUrl('https://studio.barocss.dev/', 'adapter', dirtyParams);
  assert.ok(shareUrl);
  const shareParams = new URL(shareUrl).searchParams;
  assert.equal(shareParams.get('p.thickness'), '0.0004');
  assert.equal(shareParams.get('p.bad_nan'), null);
  assert.equal(shareParams.get('p.bad_inf'), null);
  assert.equal(shareParams.get('p.bad_ninf'), null);
  assert.equal(shareParams.get('p.bad_str'), null);

  const embedUrl = buildFullStudioUrl('https://studio.barocss.dev/?embed=1', 'adapter', dirtyParams);
  const embedParams = new URL(embedUrl).searchParams;
  assert.equal(embedParams.get('p.thickness'), '0.0004');
  assert.equal(embedParams.get('p.bad_nan'), null);
  assert.equal(embedParams.get('p.bad_inf'), null);
  assert.equal(embedParams.get('p.bad_ninf'), null);
  assert.equal(embedParams.get('p.bad_str'), null);
});

test('#1086: Current-part refusal (#1062), bare default, and local .bcad fallback remain intact', async () => {
  const adapter = applyQuickFitOverrides(cableAdapterDoc(), { thickness: 0.0004 });
  assert.equal(buildQuickFitShareUrl('https://studio.barocss.dev/', 'current', adapter.parameters), null);
  assert.equal(
    buildFullStudioUrl('https://studio.barocss.dev/?embed=1', 'current', adapter.parameters),
    'https://studio.barocss.dev/?mode=quickfit',
  );

  const bare = parseQuickFitUrl('?mode=quickfit');
  assert.deepEqual(bare, { active: true, preset: null, paramOverrides: {} });

  // Local .bcad fallback preserves exact parameters and evaluates identically.
  const encoded = encodeStudioFile(stripHistory(adapter));
  const decoded = await readStudioFile(encoded);
  assert.equal('error' in decoded, false, `Expected valid .bcad read, got: ${'error' in decoded ? decoded.error : ''}`);
  if ('error' in decoded) return;
  assert.equal(decoded.doc.parameters.thickness, 0.0004);
  expectExactBounds(decoded.doc, [72, 32, 0.0004]);
});
