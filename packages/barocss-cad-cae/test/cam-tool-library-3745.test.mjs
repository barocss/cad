import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_CAM_TOOL_ENTRIES,
  createDefaultToolLibrary,
  upsertLibraryTool,
  removeLibraryTool,
  resolveLibraryTool,
  serializeToolLibrary,
  deserializeToolLibrary,
  recommendCuttingParameters,
  generatePocketToolpath2D,
  validateCamToolpathClearance,
} from '../src/index.ts';

test('#3745 tool library persists via JSON round-trip and resolves job tool references', () => {
  const lib0 = createDefaultToolLibrary('Shop Library');
  assert.ok(lib0.tools.length >= 3);
  assert.equal(BUILTIN_CAM_TOOL_ENTRIES.length, lib0.tools.length);

  const customTool = {
    id: 'user-bull-8mm-4fl',
    name: '8mm 4-Flute Bull Nose (Carbide)',
    number: 7,
    kind: 'bull-nose',
    diameterMM: 8,
    cornerRadiusMM: 1,
    flutes: 4,
    fluteLengthMM: 20,
    shankDiameterMM: 8,
    overhangMM: 28,
    substrate: 'carbide',
    holder: { diameterMM: 32, lengthMM: 45, fluteLengthMM: 28 },
  };
  const lib1 = upsertLibraryTool(lib0, customTool);
  const json = serializeToolLibrary(lib1);
  const reloaded = deserializeToolLibrary(json);

  assert.equal(reloaded.owner, 'user');
  assert.equal(reloaded.tools.length, lib0.tools.length + 1);
  const resolved = resolveLibraryTool(reloaded, 'user-bull-8mm-4fl');
  assert.equal(resolved.number, 7);
  assert.equal(resolved.holder?.diameterMM, 32);

  const lib2 = removeLibraryTool(reloaded, 'user-bull-8mm-4fl');
  assert.throws(() => resolveLibraryTool(lib2, 'user-bull-8mm-4fl'), /not found/);
  assert.throws(() => deserializeToolLibrary('{"schema":"bad"}'), /Unsupported tool library schema/);
});

test('#3745 3 sample tools x 2 materials return physics-backed feeds/speeds with provenance and user overrides', () => {
  const lib = createDefaultToolLibrary();
  const sampleToolIds = ['builtin-flat-6mm-3fl', 'builtin-ball-4mm-2fl', 'builtin-drill-5mm-2fl'];
  const materials = ['aluminum-6061', 'steel-1045'];

  for (const toolId of sampleToolIds) {
    const tool = resolveLibraryTool(lib, toolId);
    const al = recommendCuttingParameters({ tool, material: materials[0] });
    const st = recommendCuttingParameters({ tool, material: materials[1] });

    assert.equal(al.toolRef.toolId, toolId);
    assert.equal(al.provenance.spindleRpm.source, 'physics-model');
    assert.equal(al.provenance.feedPerToothMM.source, 'material-db');
    assert.equal(al.provenance.feedRateMMPerMin.source, 'physics-model');
    assert.equal(al.provenance.axialDepthMM.source, 'assumed');
    assert.ok(al.cutParams.spindleRpm > st.cutParams.spindleRpm, 'Aluminum RPM should exceed Steel 1045 RPM');
    assert.ok(al.cutParams.feedRateMMPerMin > st.cutParams.feedRateMMPerMin, 'Aluminum feed should exceed Steel 1045 feed');
    assert.ok(al.physics.peakResultantLateralForceN > 0);
    assert.ok(al.holder && al.holder.diameterMM > tool.diameterMM);

    // Manual overrides flip provenance to user-override
    const overridden = recommendCuttingParameters({
      tool,
      material: 'steel-1045',
      spindleRpmOverride: 4200,
      feedRateOverrideMMPerMin: 350,
      axialDepthMM: 1.0,
      radialEngagementMM: 1.5,
    });
    assert.equal(overridden.provenance.spindleRpm.source, 'user-override');
    assert.equal(overridden.provenance.spindleRpm.value, 4200);
    assert.equal(overridden.provenance.feedRateMMPerMin.source, 'user-override');
    assert.equal(overridden.provenance.feedRateMMPerMin.value, 350);
    assert.equal(overridden.provenance.axialDepthMM.source, 'user-override');
    assert.equal(overridden.provenance.radialEngagementMM.source, 'user-override');
  }
});

test('#3745 high-overhang / aggressive-cut combination attaches deflection and chatter warnings and integrates holder clearance', () => {
  const slenderTool = {
    id: 'slender-3mm-long',
    name: '3mm Long-Reach Endmill (HSS)',
    number: 9,
    kind: 'flat-endmill',
    diameterMM: 3,
    flutes: 2,
    fluteLengthMM: 12,
    shankDiameterMM: 3,
    overhangMM: 55,
    substrate: 'hss',
    holder: { diameterMM: 30, lengthMM: 40, fluteLengthMM: 14 },
  };

  const rec = recommendCuttingParameters({
    tool: slenderTool,
    material: 'stainless-304',
    axialDepthMM: 8,
    radialEngagementMM: 2.5,
    spindleRpmOverride: 6000,
    feedPerToothOverrideMM: 0.08,
    machineLimits: {
      maxAllowedDeflectionMM: 0.02,
      modalStiffnessNPerM: 4e6,
    },
  });

  assert.ok(rec.warnings.some(w => w.code === 'EXCESSIVE_DEFLECTION'), 'Expected EXCESSIVE_DEFLECTION warning');
  assert.ok(rec.warnings.some(w => w.code === 'CHATTER_RISK'), 'Expected CHATTER_RISK warning');
  assert.equal(rec.chatter.stableAtRecommendedDepth, false);

  // Holder from library feeds directly into validateCamToolpathClearance
  const tp = generatePocketToolpath2D(rec.toolSpec, { ...rec.cutParams, safeZMM: 10 }, {
    boundary: [[10, 10], [30, 10], [30, 30], [10, 30]],
    topZMM: 0,
    bottomZMM: -4,
  });
  // Tall fixture at Z=25..40 clears cutter tip (Z=10) but hits the 30 mm holder starting 14 mm above tip
  const holderFixture = [{ id: 'tall_clamp', min: [3, 3, 25], max: [10, 10, 40] }];
  const clearance = validateCamToolpathClearance(tp, {
    fixtures: holderFixture,
    holder: rec.holder,
    startPosition: [0, 0, 10],
  });
  assert.equal(clearance.ok, false);
  assert.ok(clearance.collisions.some(c => c.target === 'holder-fixture'));
});
