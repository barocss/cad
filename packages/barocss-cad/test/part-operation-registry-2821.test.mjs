import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepFromPrismatic,
  checkOutput,
  evaluateCadPart,
  hasPartOperation,
  listRegisteredPartOperations,
  massPropertiesOf,
  outputOf,
  prismaticFromProfile,
  registerPartOperation,
  unregisterPartOperation,
} from '../dist/index.js';

test('PartOperationRegistry registers, evaluates, and disposes custom domain operations (#2821 Stage 2)', () => {
  const kind = 'test-custom-hex-pillar';
  assert.equal(hasPartOperation(kind), false);

  const dispose = registerPartOperation(kind, (feature, ctx) => {
    const radius = ctx.dim(feature.radius, 'radius', true);
    const height = ctx.dim(feature.height, 'height', true);
    return () => {
      const outer = Array.from({ length: 6 }, (_, i) => {
        const a = (i * Math.PI) / 3;
        return { kind: 'line', start: [radius * Math.cos(a), radius * Math.sin(a)] };
      });
      const prism = prismaticFromProfile({ outer, height, from: 0, tag: ctx.at });
      return { kind: 'solid', brep: brepFromPrismatic(prism, { id: ctx.at }) };
    };
  }, { domain: 'test-domain' });

  try {
    assert.equal(hasPartOperation(kind), true);
    assert.ok(listRegisteredPartOperations().some(r => r.kind === kind && r.domain === 'test-domain'));
    assert.throws(() => registerPartOperation(kind, () => () => ({ kind: 'solid', breps: [] })), /already registered/);

    const evaluated = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: { R: 10, H: 25 },
      features: [
        { id: 'hex', kind, radius: { parameter: 'R' }, height: { parameter: 'H' } },
        { id: 'hole', kind: 'hole', target: 'hex', center: [0, 0], radius: 3, axis: 'z' },
      ],
    });

    const out = outputOf(evaluated, 'hole');
    assert.ok(out);
    const report = checkOutput(out);
    assert.equal(report.valid, true, report.issues.join('; '));

    const expectedArea = (3 * Math.sqrt(3) / 2) * 10 * 10 - Math.PI * 3 * 3;
    const vol = massPropertiesOf(out, 1).volume;
    assert.ok(Math.abs(vol - expectedArea * 25) < 1e-3, `volume ${vol} vs expected ${expectedArea * 25}`);
  } finally {
    dispose();
  }

  assert.equal(hasPartOperation(kind), false);
  assert.equal(unregisterPartOperation(kind), false);
});
