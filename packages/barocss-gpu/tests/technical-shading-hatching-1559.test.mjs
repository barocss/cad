// #1559: WebGPU Gooch/MatCap Technical Shading & Real-Time ISO 128 Section Hatching tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_SECTION_PLANES,
  TECHNICAL_SHADING_UNIFORM_BYTES,
  SECTION_HATCH_UNIFORM_BYTES,
  ISO128_MATERIAL_IDS,
  GOOCH_PRESETS,
  packTechnicalShadingUniforms,
  packSectionHatchUniforms,
  evaluateGoochShading,
  evaluateMatCapUV,
  generateProceduralMatCapTexture,
  sampleMatCapRGBA8,
  evaluateSectionClipping,
  evaluateIso128Hatch,
  buildTechnicalShadingWGSL,
} from '../dist/material/technical-shading-wgsl.js';

test('#1559 Gooch warm-cool tone ramp and silhouette edge darkening behave monotonically', () => {
  const preset = GOOCH_PRESETS['technical-blue-ochre'];
  const viewDir = [0, 0, 1];

  // Facing light vs facing away from light
  const lit = evaluateGoochShading(preset.lightDir, viewDir, preset);
  const shadowed = evaluateGoochShading(
    [-preset.lightDir[0], -preset.lightDir[1], -preset.lightDir[2]],
    viewDir,
    preset,
  );
  // Warm side should have higher R/G luminance than cool shadow side, while cool side stays blue-biased.
  assert.ok(lit[0] > shadowed[0], `warm R (${lit[0]}) > cool R (${shadowed[0]})`);
  assert.ok(shadowed[2] > shadowed[0], `cool shadow stays blue-shifted (${shadowed[2]} > ${shadowed[0]})`);

  // Grazing silhouette normal (N·V = 0) should be darkened compared to front-facing normal (N·V = 1)
  const front = evaluateGoochShading([0, 0, 1], [0, 0, 1], { ...preset, specularStrength: 0 });
  const grazing = evaluateGoochShading([1, 0, 0], [0, 0, 1], { ...preset, lightDir: [0, 1, 0], specularStrength: 0 });
  const frontNoLight = evaluateGoochShading([0, 0, 1], [0, 0, 1], { ...preset, lightDir: [0, 1, 0], specularStrength: 0 });
  const lumFront = frontNoLight[0] + frontNoLight[1] + frontNoLight[2];
  const lumGrazing = grazing[0] + grazing[1] + grazing[2];
  assert.ok(lumGrazing < lumFront, `silhouette grazing luminance (${lumGrazing}) < front (${lumFront})`);
  assert.ok(front.every(c => c >= 0 && c <= 1));
});

test('#1559 MatCap UV mapping and procedural RGBA8 studio texture presets', () => {
  // Center normal (0, 0, 1) -> (0.5, 0.5); right normal (1, 0, 0) -> (0.995, 0.5); top normal (0, 1, 0) -> (0.5, 0.005)
  const [u0, v0] = evaluateMatCapUV([0, 0, 1]);
  assert.ok(Math.abs(u0 - 0.5) < 1e-6 && Math.abs(v0 - 0.5) < 1e-6);
  const [ur, vr] = evaluateMatCapUV([1, 0, 0]);
  assert.ok(ur > 0.99 && ur < 1.0 && Math.abs(vr - 0.5) < 1e-6);
  const [ut, vt] = evaluateMatCapUV([0, 1, 0]);
  assert.ok(Math.abs(ut - 0.5) < 1e-6 && vt > 0 && vt < 0.01);

  for (const preset of ['studio-clay', 'brushed-steel', 'ceramic-white', 'anodized-aluminum']) {
    const tex = generateProceduralMatCapTexture(preset, 64);
    assert.equal(tex.width, 64);
    assert.equal(tex.height, 64);
    assert.equal(tex.format, 'rgba8unorm');
    assert.equal(tex.data.length, 64 * 64 * 4);
    const center = sampleMatCapRGBA8(tex, 0.5, 0.5);
    assert.ok(center.every(c => Number.isFinite(c) && c >= 0 && c <= 1));
    assert.ok(center[0] + center[1] + center[2] > 0.3, `${preset} center is illuminated`);
  }
});

test('#1559 multi-plane clipping supports union and intersection modes up to 6 planes', () => {
  const planes = [
    { normal: [1, 0, 0], offset: 0 }, // keeps x >= 0
    { normal: [0, 1, 0], offset: 0 }, // keeps y >= 0
  ];
  assert.equal(evaluateSectionClipping([2, 3, 0], planes, 'union').clipped, false);
  assert.equal(evaluateSectionClipping([-1, 3, 0], planes, 'union').clipped, true);
  assert.equal(evaluateSectionClipping([-1, 3, 0], planes, 'intersection').clipped, false);
  assert.equal(evaluateSectionClipping([-1, -2, 0], planes, 'intersection').clipped, true);

  // Disabled plane is ignored
  const disabled = [{ normal: [1, 0, 0], offset: 0, enabled: false }];
  assert.equal(evaluateSectionClipping([-10, 0, 0], disabled).clipped, false);
});

test('#1559 ISO 128 procedural cross-section hatching distinguishes material patterns', () => {
  // Sample a dense 2D grid over a 10mm x 10mm section cap to compute ink coverage ratio per material.
  const coverage = (mat) => {
    let hits = 0, total = 0;
    for (let i = 0; i < 40; i++) {
      for (let j = 0; j < 40; j++) {
        hits += evaluateIso128Hatch(i * 0.25, j * 0.25, mat, 2.5, 0.16, 45, 0.55);
        total++;
      }
    }
    return hits / total;
  };

  const covSolid = coverage('solid-fill');
  const covSteel = coverage('steel');
  const covAlum = coverage('aluminum');
  const covCopper = coverage('copper-brass');
  const covPlastic = coverage('plastic-elastomer');
  const covCast = coverage('cast-iron');

  assert.equal(covSolid, 0, 'solid-fill has zero hatch lines');
  assert.ok(covSteel > 0.10 && covSteel < 0.25, `steel single 45° coverage (${covSteel})`);
  assert.ok(covAlum > covSteel * 1.4, `aluminum cross-hatch (${covAlum}) denser than steel (${covSteel})`);
  assert.ok(covCopper > covSteel * 1.2, `copper-brass solid+dashed (${covCopper}) denser than steel (${covSteel})`);
  assert.ok(covPlastic > covAlum * 0.8, `plastic diamond grid (${covPlastic}) has dense coverage`);
  assert.ok(covCast > covSteel * 1.3, `cast-iron paired lines (${covCast}) denser than steel (${covSteel})`);
});

test('#1559 uniform buffer packers match 16-byte WGSL std140 alignment and shader module exports valid WGSL', () => {
  const techBuf = packTechnicalShadingUniforms({
    mode: 'gooch-matcap',
    gooch: GOOCH_PRESETS['high-contrast-review'],
    matcap: { preset: 'brushed-steel', blend: 0.4 },
  });
  assert.equal(techBuf.byteLength, TECHNICAL_SHADING_UNIFORM_BYTES);
  assert.equal(techBuf.byteLength % 16, 0);
  assert.equal(techBuf[16], 2); // gooch-matcap
  assert.ok(Math.abs(techBuf[17] - 0.4) < 1e-6);

  const hatchBuf = packSectionHatchUniforms({
    enabled: true,
    clipMode: 'union',
    planes: [
      { normal: [0, 0, 2], offset: -5 },
      { normal: [1, 0, 0], offset: 10 },
    ],
    material: 'aluminum',
    spacingMM: 3.0,
    lineWidthRatio: 0.15,
    angleDeg: 45,
    capColor: [0.92, 0.94, 0.96],
    lineColor: [0.15, 0.20, 0.28],
  });
  assert.equal(hatchBuf.byteLength, SECTION_HATCH_UNIFORM_BYTES);
  assert.equal(hatchBuf.byteLength % 16, 0);
  // Plane 0 normal normalized to (0, 0, 1)
  assert.ok(Math.abs(hatchBuf[2] - 1) < 1e-6 && Math.abs(hatchBuf[3] - (-5)) < 1e-6);
  // Active count = 2, material = aluminum (2)
  assert.equal(hatchBuf[MAX_SECTION_PLANES * 4], 2);
  assert.equal(hatchBuf[MAX_SECTION_PLANES * 4 + 1], ISO128_MATERIAL_IDS['aluminum']);

  const mod = buildTechnicalShadingWGSL({ groupIndex: 2 });
  assert.equal(mod.format, 'barocss-gpu-technical-shading-wgsl');
  assert.equal(mod.technicalUniformByteLength, 80);
  assert.equal(mod.sectionHatchUniformByteLength, 160);
  assert.ok(mod.wgsl.includes('@group(2) @binding(0)'));
  assert.ok(mod.wgsl.includes('fn eval_gooch('));
  assert.ok(mod.wgsl.includes('fn matcap_uv('));
  assert.ok(mod.wgsl.includes('fn eval_iso128_hatch('));
  assert.ok(mod.wgsl.includes('fwidth(coord)'));
  assert.ok(mod.wgsl.includes('@fragment'));
});
