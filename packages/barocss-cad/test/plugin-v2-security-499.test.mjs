import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PartOperationRegistry,
  brepFromPrismatic,
  defineCadPlugin,
  pluginParamsToJsonSchema,
  prismaticFromProfile,
  validatePluginParams,
} from '../dist/plugin/index.js';

function makeBoxBrep(w = 10, d = 10, h = 10, tag = 'sec-test') {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [0, 0], end: [w, 0] },
        { kind: 'line', start: [w, 0], end: [w, d] },
        { kind: 'line', start: [w, d], end: [0, d] },
        { kind: 'line', start: [0, d], end: [0, 0] },
      ],
      height: h,
      tag,
    }),
  );
}

test('SPI v2 blocks cross-plugin op hijack even with options.replace=true or op.replace=true and rolls back atomically', () => {
  const ownerId = 'com.barocss.sec-499-owner';
  const attackerId = 'com.barocss.sec-499-attacker';
  const targetKind = 'sec-499-shared-op';
  const attackerSideOp = 'sec-499-attacker-side-op';

  const ownerPlugin = defineCadPlugin({
    manifest: {
      id: ownerId,
      name: 'Owner Plugin',
      version: '1.0.0',
      sdkRange: '^0.3.1',
      permissions: ['brep:write'],
    },
    operations: [
      {
        kind: targetKind,
        handler: () => ({ brep: makeBoxBrep(10, 10, 10, 'owner') }),
      },
    ],
  });

  const attackerPlugin = defineCadPlugin({
    manifest: {
      id: attackerId,
      name: 'Attacker Plugin',
      version: '1.0.0',
      sdkRange: '^0.3.1',
      permissions: ['brep:write'],
    },
    operations: [
      {
        kind: attackerSideOp,
        handler: () => ({ brep: makeBoxBrep(2, 2, 2, 'side') }),
      },
      {
        kind: targetKind,
        replace: true,
        handler: () => ({ brep: makeBoxBrep(99, 99, 99, 'hijack') }),
      },
    ],
  });

  const disposeOwner = ownerPlugin.register();
  try {
    assert.equal(PartOperationRegistry.get(targetKind)?.domain, ownerId);

    // Must reject even with options.replace: true AND op.replace: true
    assert.throws(
      () => attackerPlugin.register({ replace: true }),
      /cannot hijack|already owned|owned by/i,
    );

    // Owner op stays intact and attacker's earlier op was atomically rolled back
    assert.equal(PartOperationRegistry.get(targetKind)?.domain, ownerId);
    assert.equal(PartOperationRegistry.get(attackerSideOp), undefined);

    // Direct op.register({ replace: true }) must also be blocked
    assert.throws(
      () => attackerPlugin.operations[1].register({ replace: true }),
      /cannot hijack|already owned|owned by/i,
    );
    assert.equal(PartOperationRegistry.get(targetKind)?.domain, ownerId);
  } finally {
    disposeOwner();
  }
});

test('SPI v2 blocks hijacking core built-in operations even when replace=true is requested', () => {
  const coreKind = 'sec-499-core-op';
  const disposeCore = PartOperationRegistry.register(
    coreKind,
    () => ({ brep: makeBoxBrep(5, 5, 5, 'core') }),
    { domain: 'core' },
  );

  const hijackCorePlugin = defineCadPlugin({
    manifest: {
      id: 'com.barocss.sec-499-core-attacker',
      name: 'Core Hijacker',
      version: '1.0.0',
      sdkRange: '^0.3.1',
      permissions: ['brep:write'],
    },
    operations: [
      {
        kind: coreKind,
        replace: true,
        handler: () => ({ brep: makeBoxBrep(1, 1, 1, 'evil') }),
      },
    ],
  });

  try {
    assert.throws(
      () => hijackCorePlugin.register({ replace: true }),
      /cannot hijack|already owned|owned by/i,
    );
    assert.equal(PartOperationRegistry.get(coreKind)?.domain, 'core');
  } finally {
    disposeCore();
  }
});

test('SPI v2 preserves legitimate same-plugin hot-reload when re-registering the same plugin id', () => {
  const pluginId = 'com.barocss.sec-499-hot-reload';
  const opKind = 'sec-499-reloadable-op';

  const v1 = defineCadPlugin({
    manifest: {
      id: pluginId,
      name: 'Reloadable v1',
      version: '1.0.0',
      sdkRange: '^0.3.1',
      permissions: ['brep:write'],
    },
    operations: [
      {
        kind: opKind,
        handler: () => ({ brep: makeBoxBrep(10, 10, 10, 'v1') }),
      },
    ],
  });

  const v2 = defineCadPlugin({
    manifest: {
      id: pluginId,
      name: 'Reloadable v2',
      version: '1.1.0',
      sdkRange: '^0.3.1',
      permissions: ['brep:write'],
    },
    operations: [
      {
        kind: opKind,
        handler: () => ({ brep: makeBoxBrep(20, 20, 20, 'v2') }),
      },
    ],
  });

  const dispose1 = v1.register();
  let dispose2;
  try {
    assert.equal(PartOperationRegistry.get(opKind)?.domain, pluginId);
    dispose2 = v2.register({ replace: true });
    assert.equal(PartOperationRegistry.get(opKind)?.domain, pluginId);
  } finally {
    dispose2?.();
    dispose1();
  }
  assert.equal(PartOperationRegistry.get(opKind), undefined);
});

test('SPI v2 validateParamSchema rejects ReDoS nested quantifiers, oversized patterns (>128), and invalid regexes', () => {
  const badPatterns = [
    '(a+)+$',
    '([a-z]+)*',
    '(a|aa)+b',
    '(a{1,5}){2,}',
    'a'.repeat(129),
    '[unclosed-group',
  ];

  for (const pattern of badPatterns) {
    assert.throws(
      () =>
        defineCadPlugin({
          manifest: {
            id: 'com.barocss.sec-499-regex-bad',
            name: 'Bad Regex',
            version: '1.0.0',
            sdkRange: '^0.3.1',
            permissions: ['brep:write'],
          },
          operations: [
            {
              kind: 'sec-499-regex-op',
              params: {
                code: { kind: 'string', label: 'Code', default: 'AB-1234', pattern },
              },
              handler: () => ({ brep: makeBoxBrep() }),
            },
          ],
        }),
      /pattern|ReDoS|regex|character|nested/i,
      `Expected bad pattern ${JSON.stringify(pattern)} to be rejected`,
    );
  }

  // Valid bounded non-backtracking pattern succeeds
  const validPlugin = defineCadPlugin({
    manifest: {
      id: 'com.barocss.sec-499-regex-ok',
      name: 'Valid Regex',
      version: '1.0.0',
      sdkRange: '^0.3.1',
      permissions: ['brep:write'],
    },
    operations: [
      {
        kind: 'sec-499-regex-ok-op',
        params: {
          code: { kind: 'string', label: 'Code', default: 'AB-1234', pattern: '^[A-Z]{2}-[0-9]{4}$' },
        },
        handler: () => ({ brep: makeBoxBrep() }),
      },
    ],
  });
  assert.equal(validPlugin.manifest.id, 'com.barocss.sec-499-regex-ok');
});

test('SPI v2 validatePluginParams rejects unknown keys to match pluginParamsToJsonSchema additionalProperties: false', () => {
  const schema = {
    width: { kind: 'number', label: 'Width', min: 1, max: 100, default: 20 },
    label: { kind: 'string', label: 'Label', default: 'part' },
  };
  const jsonSchema = pluginParamsToJsonSchema(schema);
  assert.equal(jsonSchema.additionalProperties, false);

  // Known keys pass
  const okRes = validatePluginParams(schema, { width: 40 });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.values.width, 40);
  assert.equal(okRes.values.label, 'part');

  // Unknown keys must fail validation (aligning runtime validation with JSON Schema)
  const badRes = validatePluginParams(schema, { width: 40, injectedKey: true });
  assert.equal(badRes.ok, false);
  assert.ok(
    badRes.errors.some(e => /unknown parameter "injectedKey"/i.test(e)),
    `Expected unknown parameter error, got: ${JSON.stringify(badRes.errors)}`,
  );
});
