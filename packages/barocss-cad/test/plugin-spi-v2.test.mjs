import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf } from '../dist/index.js';
import {
  CadPluginRegistry,
  PLUGIN_SPI_VERSION,
  PartOperationRegistry,
  brepFromPrismatic,
  defineCadPlugin,
  getDfmRulePack,
  getPartCatalogProvider,
  getProfileCatalogProvider,
  getSheetBendTableProvider,
  listDfmRulePacks,
  listPartCatalogProviders,
  listProfileCatalogProviders,
  listSheetBendTableProviders,
  pluginParamsToJsonSchema,
  prismaticFromProfile,
  registerDfmRulePack,
  registerPartCatalogProvider,
  registerProfileCatalogProvider,
  registerSheetBendTableProvider,
  unregisterDfmRulePack,
  unregisterPartCatalogProvider,
  unregisterProfileCatalogProvider,
  unregisterSheetBendTableProvider,
} from '../dist/plugin/index.js';

function makeBoxBrep(w, d, h, tag = 'plugin') {
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0], end: [w, 0] },
      { kind: 'line', start: [w, 0], end: [w, d] },
      { kind: 'line', start: [w, d], end: [0, d] },
      { kind: 'line', start: [0, d], end: [0, 0] },
    ],
    height: h,
    tag,
  });
  return brepFromPrismatic(prism);
}

test('defineCadPlugin v2 validates manifest/params, generates MCP JSON schemas, executes in evaluateCadPart, and disposes cleanly', async () => {
  assert.equal(PLUGIN_SPI_VERSION, 2);

  const plugin = defineCadPlugin({
    manifest: {
      id: 'com.barocss.demo-gears',
      name: 'Demo Parametric Blank Plugin',
      version: '1.2.0',
      sdkRange: '^0.3.1',
      permissions: ['brep:read', 'brep:write', 'catalog:read', 'dfm:evaluate'],
    },
    operations: [
      {
        kind: 'plugin-v2-flange-blank',
        ui: {
          label: 'Flange Blank',
          ribbonTab: 'Parts',
          ribbonGroup: 'Custom',
          icon: 'gear',
          shortcut: 'Shift+G',
        },
        mcp: {
          toolName: 'add_flange_blank',
          description: 'Create a parametric flange blank solid with configurable dimensions',
        },
        params: {
          width: {
            kind: 'length',
            label: 'Width',
            defaultMm: 40,
            minMm: 5,
            maxMm: 500,
            gizmo: { kind: 'linear', axis: 'x', anchor: 'origin' },
          },
          draftAngle: {
            kind: 'angle',
            label: 'Draft',
            defaultDeg: 2,
            minDeg: 0,
            maxDeg: 30,
            gizmo: { kind: 'angular', axis: 'z' },
          },
          teeth: {
            kind: 'integer',
            label: 'Teeth',
            default: 20,
            min: 6,
            max: 120,
          },
          module: {
            kind: 'number',
            label: 'Module',
            default: 2.0,
            min: 0.5,
            max: 10,
            unit: 'mm',
          },
          chamfered: {
            kind: 'boolean',
            label: 'Chamfered',
            default: true,
          },
          standard: {
            kind: 'enum',
            label: 'Standard',
            options: ['ISO', 'AGMA', 'DIN'],
            default: 'ISO',
          },
          skuPrefix: {
            kind: 'string',
            label: 'SKU Prefix',
            default: 'GEAR',
            minLength: 2,
            maxLength: 16,
            pattern: '^[A-Z0-9_-]+$',
          },
          mountFaces: {
            kind: 'selection',
            label: 'Mount Faces',
            entity: 'face',
            minCount: 0,
            maxCount: 4,
          },
        },
        handler: (feature, ctx) => {
          const w = ctx.dim(feature.width, 'width', true);
          const d = ctx.dim(feature.depth ?? 25, 'depth', true);
          const h = ctx.dim(feature.height ?? 10, 'height', true);
          return () => ({ kind: 'solid', brep: makeBoxBrep(w, d, h, ctx.at) });
        },
      },
    ],
    partCatalogs: [
      {
        id: 'demo-fasteners',
        name: 'Demo Fastener Catalog',
        vendor: 'BaroCSS',
        cacheTtlMs: 60_000,
        async search(query) {
          return query.toLowerCase().includes('bolt')
            ? [{ partId: 'm6-hex', name: 'M6 Hex Bolt', standard: 'ISO 4014' }]
            : [];
        },
        async getVariants(partId) {
          return [{ variantId: `${partId}-20`, partId, sku: 'ISO4014-M6x20', label: 'M6 x 20mm' }];
        },
        async resolve(variantId) {
          return {
            variantId,
            sku: 'ISO4014-M6x20',
            name: 'M6 x 20mm Hex Bolt',
            brep: makeBoxBrep(6, 6, 20, 'bolt'),
            massGrams: 5.8,
          };
        },
      },
    ],
    profileCatalogs: [
      {
        id: 'demo-8020',
        name: 'Demo 80/20 Extrusions',
        standard: '80/20 Metric',
        listProfiles() {
          return [
            {
              id: '2020-tslot',
              name: '20x20 T-Slot',
              family: 't-slot',
              dimensionsMm: { width: 20, height: 20 },
              areaMm2: 162,
            },
          ];
        },
        getProfile(profileId) {
          return profileId === '2020-tslot'
            ? {
                id: '2020-tslot',
                name: '20x20 T-Slot',
                family: 't-slot',
                dimensionsMm: { width: 20, height: 20 },
              }
            : null;
        },
      },
    ],
    sheetBendTables: [
      {
        id: 'demo-press-brake',
        name: 'Demo Press Brake K-Factors',
        vendor: 'ShopFloor',
        materials: ['AL5052', 'CRS1018'],
        lookupBendAllowance(q) {
          const kFactor = q.material === 'AL5052' ? 0.38 : 0.42;
          const rad = (q.bendAngleDeg * Math.PI) / 180;
          const bendAllowanceMm = rad * (q.innerRadiusMm + kFactor * q.thicknessMm);
          return { kFactor, bendAllowanceMm, bendDeductionMm: bendAllowanceMm * 0.5 };
        },
      },
    ],
    dfmRulePacks: [
      {
        id: 'demo-shop-dfm',
        name: 'Demo Factory CNC Rules',
        processes: ['cnc-3axis', 'cnc-5axis'],
        evaluate(input) {
          return [
            {
              ruleId: 'SHOP_MIN_FACES',
              severity: 'info',
              title: 'Face Count Audited',
              message: `Inspected ${input.brep.faces.length} faces for ${input.process}`,
              measured: input.brep.faces.length,
            },
          ];
        },
      },
    ],
  });

  assert.equal(Object.isFrozen(plugin), true);
  assert.equal(Object.isFrozen(plugin.manifest), true);
  assert.equal(plugin.manifest.spiVersion, 2);
  assert.equal(plugin.manifest.target, 'universal');
  assert.equal(plugin.manifest.studioUi, undefined);

  // Parameter validation & defaults
  const defaultValidated = plugin.validateParams('plugin-v2-flange-blank', {});
  assert.equal(defaultValidated.ok, true);
  assert.equal(defaultValidated.values.width, 40);
  assert.equal(defaultValidated.values.draftAngle, 2);
  assert.equal(defaultValidated.values.teeth, 20);
  assert.equal(defaultValidated.values.standard, 'ISO');
  assert.deepEqual(defaultValidated.values.mountFaces, []);

  const invalidValidated = plugin.validateParams('plugin-v2-flange-blank', {
    width: 2,
    teeth: 12.5,
    standard: 'INVALID',
    skuPrefix: 'bad lower',
    mountFaces: ['f1', 'f2', 'f3', 'f4', 'f5'],
  });
  assert.equal(invalidValidated.ok, false);
  assert.ok(invalidValidated.errors.length >= 5);

  // JSON Schema & MCP tool schema generation
  const mcpSchemas = plugin.toMcpToolSchemas();
  assert.equal(mcpSchemas.length, 1);
  assert.equal(mcpSchemas[0].name, 'add_flange_blank');
  assert.equal(mcpSchemas[0].inputSchema.type, 'object');
  assert.equal(mcpSchemas[0].inputSchema.properties.width.minimum, 5);
  assert.deepEqual(mcpSchemas[0].inputSchema.properties.standard.enum, ['ISO', 'AGMA', 'DIN']);
  assert.equal(mcpSchemas[0].inputSchema.properties.mountFaces.type, 'array');

  const rawJsonSchema = pluginParamsToJsonSchema(plugin.operations[0].params);
  assert.equal(rawJsonSchema.additionalProperties, false);

  // Register atomically & execute end-to-end
  const dispose = plugin.register();
  try {
    assert.equal(CadPluginRegistry.has('com.barocss.demo-gears'), true);
    assert.equal(PartOperationRegistry.has('plugin-v2-flange-blank'), true);
    assert.ok(CadPluginRegistry.listMcpToolSchemas().some((s) => s.name === 'add_flange_blank'));

    // Execute plugin operation inside evaluateCadPart
    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [{ id: 'gear1', kind: 'plugin-v2-flange-blank', width: 55, depth: 30, height: 12 }],
    });
    const out = outputOf(snap, 'gear1');
    assert.equal(out.brep.faces.length, 6);

    // Query all 4 registered catalog / DFM providers
    const cat = getPartCatalogProvider('demo-fasteners');
    assert.ok(cat);
    const found = await cat.search('hex bolt');
    assert.equal(found.length, 1);
    const resolved = await cat.resolve('m6-hex-20');
    assert.equal(resolved.sku, 'ISO4014-M6x20');
    assert.equal(resolved.brep.faces.length, 6);

    const prof = getProfileCatalogProvider('demo-8020');
    assert.ok(prof);
    assert.equal((await prof.getProfile('2020-tslot'))?.areaMm2, undefined);
    assert.equal((await prof.listProfiles()).length, 1);

    const bend = getSheetBendTableProvider('demo-press-brake');
    assert.ok(bend);
    const ba = await bend.lookupBendAllowance({
      material: 'AL5052',
      thicknessMm: 2,
      innerRadiusMm: 2,
      bendAngleDeg: 90,
    });
    assert.equal(ba.kFactor, 0.38);
    assert.ok(ba.bendAllowanceMm > 4);

    assert.equal(listDfmRulePacks('cnc-3axis').length, 1);
    assert.equal(listDfmRulePacks('fdm-3dp').length, 0);
    const findings = await getDfmRulePack('demo-shop-dfm').evaluate({
      brep: out.brep,
      process: 'cnc-3axis',
    });
    assert.equal(findings[0].ruleId, 'SHOP_MIN_FACES');
    assert.equal(findings[0].measured, 6);
  } finally {
    // Idempotent disposal tears down everything cleanly
    dispose();
    dispose();
  }

  assert.equal(CadPluginRegistry.has('com.barocss.demo-gears'), false);
  assert.equal(PartOperationRegistry.has('plugin-v2-flange-blank'), false);
  assert.equal(getPartCatalogProvider('demo-fasteners'), undefined);
  assert.equal(getProfileCatalogProvider('demo-8020'), undefined);
  assert.equal(getSheetBendTableProvider('demo-press-brake'), undefined);
  assert.equal(getDfmRulePack('demo-shop-dfm'), undefined);
});

test('atomic rollback on partial registration conflict + standalone catalog register/unregister lifecycle', () => {
  const disposeA = registerPartCatalogProvider({
    id: 'shared-cat-id',
    name: 'Existing Catalog',
    search: () => [],
    getVariants: () => [],
    resolve: () => ({ variantId: 'v', name: 'V' }),
  });

  const conflictingPlugin = defineCadPlugin({
    manifest: { id: 'com.barocss.conflict', name: 'Conflict Plugin', version: '0.1.0' },
    operations: [
      {
        kind: 'plugin-v2-should-rollback',
        handler: () => () => ({ kind: 'solid', brep: makeBoxBrep(10, 10, 10) }),
      },
    ],
    partCatalogs: [
      {
        id: 'shared-cat-id',
        name: 'Colliding Catalog',
        search: () => [],
        getVariants: () => [],
        resolve: () => ({ variantId: 'v2', name: 'V2' }),
      },
    ],
  });

  try {
    // Registration must fail AND roll back the already-registered operation atomically!
    assert.throws(() => conflictingPlugin.register(), /already registered/);
    assert.equal(PartOperationRegistry.has('plugin-v2-should-rollback'), false);
    assert.equal(CadPluginRegistry.has('com.barocss.conflict'), false);

    // Standalone profile, bend-table, and DFM rule-pack unregister APIs
    const d1 = registerProfileCatalogProvider({
      id: 'standalone-prof',
      name: 'Standalone Profile',
      listProfiles: () => [],
      getProfile: () => null,
    });
    const d2 = registerSheetBendTableProvider({
      id: 'standalone-bend',
      name: 'Standalone Bend',
      lookupBendAllowance: () => null,
    });
    const d3 = registerDfmRulePack({
      id: 'standalone-dfm',
      name: 'Standalone DFM',
      processes: ['*'],
      evaluate: () => [],
    });

    assert.ok(listPartCatalogProviders().some((p) => p.id === 'shared-cat-id'));
    assert.ok(listProfileCatalogProviders().some((p) => p.id === 'standalone-prof'));
    assert.ok(listSheetBendTableProviders().some((p) => p.id === 'standalone-bend'));
    assert.ok(listDfmRulePacks('sla-3dp').some((p) => p.id === 'standalone-dfm'));

    assert.equal(unregisterProfileCatalogProvider('standalone-prof'), true);
    assert.equal(unregisterSheetBendTableProvider('standalone-bend'), true);
    assert.equal(unregisterDfmRulePack('standalone-dfm'), true);
    // Calling stale disposers afterwards is a safe no-op
    d1();
    d2();
    d3();
  } finally {
    disposeA();
    assert.equal(unregisterPartCatalogProvider('shared-cat-id'), false);
  }
});

test('defineCadPlugin rejects malformed manifests, invalid param bounds, and invalid MCP tool names', () => {
  assert.throws(
    () => defineCadPlugin({ manifest: { id: 'bad id!', name: 'X', version: '1.0.0' } }),
    /manifest\.id/,
  );
  assert.throws(
    () => defineCadPlugin({ manifest: { id: 'ok.id', name: 'X', version: 'not-semver' } }),
    /SemVer/,
  );
  assert.throws(
    () =>
      defineCadPlugin({
        manifest: { id: 'ok.id', name: 'X', version: '1.0.0' },
        operations: [
          {
            kind: 'bad-bounds',
            params: { len: { kind: 'length', defaultMm: 10, minMm: 50, maxMm: 20 } },
            handler: () => () => ({ kind: 'solid', brep: makeBoxBrep(10, 10, 10) }),
          },
        ],
      }),
    /minMm > maxMm/,
  );
  assert.throws(
    () =>
      defineCadPlugin({
        manifest: { id: 'ok.id', name: 'X', version: '1.0.0' },
        operations: [
          {
            kind: 'bad-mcp',
            mcp: { toolName: 'Bad-Tool-Name', description: 'oops' },
            handler: () => () => ({ kind: 'solid', brep: makeBoxBrep(10, 10, 10) }),
          },
        ],
      }),
    /mcp\.toolName/,
  );
});

test('defineCadPlugin supports optional target and studioUi Studio extension contract with strict validation', () => {
  const studioPlugin = defineCadPlugin({
    manifest: {
      id: 'com.barocss.studio-mesh-panel',
      name: 'Studio Mesh Bridge Panel',
      version: '0.4.0',
      target: 'studio',
      studioUi: {
        panelId: 'mesh-bridge-drawer',
        title: 'Mesh Importer',
        slot: 'right-drawer',
        capabilities: ['selection:read', 'mesh:import', 'feature:insert', 'document:export'],
        iframeEntry: 'https://plugins.barocss.com/mesh-bridge/index.html',
      },
    },
  });

  assert.equal(studioPlugin.manifest.target, 'studio');
  assert.ok(studioPlugin.manifest.studioUi);
  assert.equal(Object.isFrozen(studioPlugin.manifest.studioUi), true);
  assert.equal(Object.isFrozen(studioPlugin.manifest.studioUi.capabilities), true);
  assert.equal(studioPlugin.manifest.studioUi.panelId, 'mesh-bridge-drawer');
  assert.equal(studioPlugin.manifest.studioUi.title, 'Mesh Importer');
  assert.equal(studioPlugin.manifest.studioUi.slot, 'right-drawer');
  assert.deepEqual(studioPlugin.manifest.studioUi.capabilities, [
    'selection:read',
    'mesh:import',
    'feature:insert',
    'document:export',
  ]);
  assert.equal(
    studioPlugin.manifest.studioUi.iframeEntry,
    'https://plugins.barocss.com/mesh-bridge/index.html',
  );

  // Universal plugin with optional modal studioUi (no iframeEntry)
  const hybridPlugin = defineCadPlugin({
    manifest: {
      id: 'com.barocss.hybrid-panel',
      name: 'Hybrid Inspector',
      version: '1.0.0',
      studioUi: {
        panelId: 'hybrid-modal',
        title: 'Quick Inspector',
        slot: 'modal',
        capabilities: ['selection:read'],
      },
    },
  });
  assert.equal(hybridPlugin.manifest.target, 'universal');
  assert.equal(hybridPlugin.manifest.studioUi?.iframeEntry, undefined);

  // Reject invalid target
  assert.throws(
    () =>
      defineCadPlugin({
        manifest: { id: 'ok.id', name: 'X', version: '1.0.0', target: 'mobile' },
      }),
    /manifest\.target/,
  );

  // Reject invalid studioUi panelId, title, slot, capability, and unsafe iframeEntry
  assert.throws(
    () =>
      defineCadPlugin({
        manifest: {
          id: 'ok.id',
          name: 'X',
          version: '1.0.0',
          studioUi: { panelId: 'bad panel!', title: 'T', slot: 'modal', capabilities: [] },
        },
      }),
    /studioUi\.panelId/,
  );
  assert.throws(
    () =>
      defineCadPlugin({
        manifest: {
          id: 'ok.id',
          name: 'X',
          version: '1.0.0',
          studioUi: { panelId: 'ok-panel', title: '   ', slot: 'modal', capabilities: [] },
        },
      }),
    /studioUi\.title/,
  );
  assert.throws(
    () =>
      defineCadPlugin({
        manifest: {
          id: 'ok.id',
          name: 'X',
          version: '1.0.0',
          studioUi: { panelId: 'ok-panel', title: 'T', slot: 'left-sidebar', capabilities: [] },
        },
      }),
    /studioUi\.slot/,
  );
  assert.throws(
    () =>
      defineCadPlugin({
        manifest: {
          id: 'ok.id',
          name: 'X',
          version: '1.0.0',
          studioUi: {
            panelId: 'ok-panel',
            title: 'T',
            slot: 'bottom-panel',
            capabilities: ['root:shell'],
          },
        },
      }),
    /studioUi\.capabilities/,
  );
  assert.throws(
    () =>
      defineCadPlugin({
        manifest: {
          id: 'ok.id',
          name: 'X',
          version: '1.0.0',
          studioUi: {
            panelId: 'ok-panel',
            title: 'T',
            slot: 'bottom-panel',
            capabilities: ['selection:read'],
            iframeEntry: 'javascript:alert(1)',
          },
        },
      }),
    /disallowed URI scheme/,
  );
});
