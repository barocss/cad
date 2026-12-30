import assert from 'node:assert/strict';
import test from 'node:test';
import { booleanAnalytic } from '@barocss/cad';
import { createBoxBrep, createCylinderBrep } from '@barocss/cad/api';
import {
  ArenaStudioRenderer,
  clipMeshWithSectionCap,
  inspectionMeshesFromBreps,
  renderInspectionSheet,
  renderStudioPreview,
  renderStudioPreviewRgba,
  renderStudioTurntableStrip,
  studioPreviewMeshesFromBreps,
} from '../src/index.js';
import {
  evaluateProceduralFinish,
  inferCarbonWrapGeometry,
  resolveCpuFinish,
  toneMapHdrRgb,
} from '../src/studio-preview-materials.js';

const PNG_MAGIC = [137, 80, 78, 71, 13, 10, 26, 10];

test('renderStudioPreview renders deterministic dark & light studio PBR PNGs from B-Rep solids', async () => {
  const box = createBoxBrep(40, 30, 12);
  const bore = createCylinderBrep(7, 20, { center: [20, 15, -4] });
  const bracket = booleanAnalytic(box, bore, 'difference');

  const meshes = studioPreviewMeshesFromBreps([bracket]);
  assert.equal(meshes.length, 1);
  assert.ok((meshes[0].faceRanges?.length ?? 0) >= 7);

  const darkA = await renderStudioPreview(meshes, { width: 320, height: 240, ssaa: 2, theme: 'dark' });
  const darkB = await renderStudioPreview(meshes, { width: 320, height: 240, ssaa: 2, theme: 'dark' });
  assert.deepEqual([...darkA.png.subarray(0, 8)], PNG_MAGIC);
  assert.equal(darkA.width, 320);
  assert.equal(darkA.height, 240);
  assert.ok(darkA.triangles > 10);
  assert.ok(darkA.visiblePixels > 2000);
  // Exact byte-for-byte determinism across runs
  assert.deepEqual(darkA.png, darkB.png);

  const light = await renderStudioPreview(meshes, { width: 320, height: 240, ssaa: 1, theme: 'light' });
  assert.deepEqual([...light.png.subarray(0, 8)], PNG_MAGIC);
  assert.ok(light.visiblePixels > 2000);

  // Corner pixel reflects dark vs light studio backdrop
  const darkRgba = renderStudioPreviewRgba(meshes, { width: 120, height: 90, ssaa: 1, theme: 'dark' });
  const lightRgba = renderStudioPreviewRgba(meshes, { width: 120, height: 90, ssaa: 1, theme: 'light' });
  assert.ok(darkRgba.rgba[0] < 45, `expected dark backdrop R < 45, got ${darkRgba.rgba[0]}`);
  assert.ok(lightRgba.rgba[0] > 210, `expected light backdrop R > 210, got ${lightRgba.rgba[0]}`);
});

test('ArenaStudioRenderer reuses arena across multi-body exploded turntable frames', async () => {
  const base = createBoxBrep(36, 36, 8);
  const post = createCylinderBrep(6, 24, { center: [18, 18, 8] });
  const meshes = studioPreviewMeshesFromBreps([base, post]);

  const renderer = new ArenaStudioRenderer(160, 120, 1);
  const f0 = renderer.render(meshes, { azimuth: 0, explode: 0 });
  const f1 = renderer.render(meshes, { azimuth: Math.PI * 0.5, explode: 0.6 });
  assert.ok(f0.visiblePixels > 800);
  assert.ok(f1.visiblePixels > 600);
  assert.notDeepEqual(f0.rgba, f1.rgba);

  const strip = await renderStudioTurntableStrip(meshes, {
    width: 160,
    height: 120,
    frames: 6,
    columns: 3,
    ssaa: 1,
    explode: 0.35,
  });
  assert.deepEqual([...strip.png.subarray(0, 8)], PNG_MAGIC);
  assert.equal(strip.width, 480);
  assert.equal(strip.height, 240);
  assert.equal(strip.frames, 6);
  assert.equal(strip.columns, 3);
  assert.equal(strip.rows, 2);
  assert.ok(strip.triangles > 20);
});

test('ArenaStudioRenderer 2-pass glass composites inner orange marker, thin-film tint, and handles non-finite inputs', () => {
  // Centered opaque orange marker protruding just above housing (z=20) under transmissive lcd_glass (z=20.2..21.8).
  const markerBrep = createCylinderBrep(8, 6, { center: [0, 0, 14.15] });
  const glassBrep = createBoxBrep(30, 44, 1.6);
  const housingBrep = createBoxBrep(40, 60, 20);
  const [rawHousing, rawMarker, rawGlass] = studioPreviewMeshesFromBreps([housingBrep, markerBrep, glassBrep]);

  const shiftMesh = (m: typeof rawGlass, dx: number, dy: number, dz: number) => {
    const pos = new Float32Array(m.positions.length);
    for (let i = 0; i < m.positions.length; i += 3) {
      pos[i] = m.positions[i] + dx;
      pos[i + 1] = m.positions[i + 1] + dy;
      pos[i + 2] = m.positions[i + 2] + dz;
    }
    return { ...m, positions: pos };
  };

  const housing = { ...shiftMesh(rawHousing, -20, -30, 0), color: [0.07, 0.08, 0.1] as const, metallic: 0.65, roughness: 0.42 };
  const marker = { ...rawMarker, color: [0.69, 0.10, 0.024] as const, metallic: 0.05, roughness: 0.35 };
  const glassBase = shiftMesh(rawGlass, -15, -22, 20.2);

  const viewOpts = { width: 200, height: 160, ssaa: 1 as const, azimuth: 0, elevation: Math.PI / 2 - 1e-4, theme: 'light' as const };
  const opaqueGlass = { ...glassBase, color: [0.015, 0.026, 0.04] as const, metallic: 0.1, roughness: 0.06, opacity: 1, transmission: 0 };
  const transGlass = { ...opaqueGlass, opacity: 0.35, transmission: 0.82, ior: 1.52, film: 0.45 };
  const pureTransGlass = { ...opaqueGlass, opacity: 1, transmission: 0.88, ior: 1.52, film: 0 };
  const filmedGlass = { ...pureTransGlass, film: 0.85 };

  const resOpaque = renderStudioPreviewRgba([housing, marker, opaqueGlass], viewOpts);
  const resTrans = renderStudioPreviewRgba([housing, marker, transGlass], viewOpts);
  const resPureTrans = renderStudioPreviewRgba([housing, marker, pureTransGlass], viewOpts);
  const resFilmed = renderStudioPreviewRgba([housing, marker, filmedGlass], viewOpts);

  const sampleCenter = (res: typeof resOpaque) => {
    const cx = Math.floor(res.width / 2);
    const cy = Math.floor(res.height / 2);
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let n = 0;
    for (let y = cy - 4; y <= cy + 4; y++) {
      for (let x = cx - 4; x <= cx + 4; x++) {
        const o = (y * res.width + x) * 4;
        rSum += res.rgba[o];
        gSum += res.rgba[o + 1];
        bSum += res.rgba[o + 2];
        n++;
      }
    }
    return { r: rSum / n, g: gSum / n, b: bSum / n };
  };

  const cOpaque = sampleCenter(resOpaque);
  const cTrans = sampleCenter(resTrans);
  const cPure = sampleCenter(resPureTrans);
  const cFilm = sampleCenter(resFilmed);

  // Opaque window hides orange marker (cool dark blue-gray), transmissive glass reveals warm orange marker.
  assert.ok(cOpaque.r - cOpaque.b < 0, `expected opaque glass cool (R < B), got ${JSON.stringify(cOpaque)}`);
  assert.ok(cTrans.r - cTrans.b > 25, `expected orange marker through lcd_glass (R - B > 25), got ${JSON.stringify(cTrans)}`);
  assert.ok(cPure.r - cPure.b > 25, `expected orange marker through transmission-only glass, got ${JSON.stringify(cPure)}`);
  // Thin-film AR coating shifts blue relative to red upward.
  assert.ok(cFilm.b - cFilm.r > cPure.b - cPure.r + 8, `expected thin-film cyan-blue tint, pure=${JSON.stringify(cPure)} film=${JSON.stringify(cFilm)}`);
  // Light theme backdrop corner stays bright.
  assert.ok(resTrans.rgba[0] > 215 && resTrans.rgba[1] > 215 && resTrans.rgba[2] > 215);

  // Pure-glass scene still reports positive visiblePixels and handles non-finite material fields gracefully.
  const onlyGlass = renderStudioPreviewRgba([
    {
      ...glassBase,
      opacity: Number.NaN,
      transmission: 0.8,
      ior: -5,
      film: Number.POSITIVE_INFINITY,
      finish: 'straight_knurl',
      finishScale: 0,
      finishStrength: Number.NaN,
      finishAxis: [0, 0, 0],
    },
  ], viewOpts);
  assert.ok(onlyGlass.visiblePixels > 500, `expected visiblePixels > 500 for glass-only scene, got ${onlyGlass.visiblePixels}`);

  // Invisible opacity=0, transmission=0 mesh does not obscure background or crash.
  const invis = renderStudioPreviewRgba([
    { ...opaqueGlass, opacity: 0, transmission: 0 },
  ], viewOpts);
  assert.equal(invis.visiblePixels, 0);

  // Regression (#5772 R1): opacity=0, transmission=0.5, ior=1.0, metallic=0, film=0 hits
  // effAlpha <= 1e-4 && spec <= 1e-4 at head-on center pixels (ndotv=1) on a curved cylinder;
  // barycentric scanline increments must still advance so grazing pixels to the right render cleanly
  // with zero scanline freeze or smearing.
  const clearCyl = {
    ...studioPreviewMeshesFromBreps([createCylinderBrep(12, 24, { center: [0, 0, -12] })])[0],
    color: [0.2, 0.25, 0.3] as const,
    metallic: 0,
    roughness: 0.2,
    opacity: 0,
    transmission: 0.5,
    ior: 1.0,
    film: 0,
  };
  const frontView = { width: 200, height: 160, ssaa: 1 as const, azimuth: 0, elevation: 0, edges: false, groundShadow: false, theme: 'light' as const };
  const bgOnly = renderStudioPreviewRgba([], frontView);
  const clearRes = renderStudioPreviewRgba([clearCyl], frontView);
  let leftChanged = 0;
  let rightChanged = 0;
  const midX = Math.floor(frontView.width / 2);
  for (let y = 0; y < frontView.height; y++) {
    for (let x = 0; x < frontView.width; x++) {
      const o = (y * frontView.width + x) * 4;
      const diff = Math.abs(clearRes.rgba[o] - bgOnly.rgba[o])
        + Math.abs(clearRes.rgba[o + 1] - bgOnly.rgba[o + 1])
        + Math.abs(clearRes.rgba[o + 2] - bgOnly.rgba[o + 2]);
      if (diff > 2) {
        if (x < midX) leftChanged++;
        else rightChanged++;
      }
    }
  }
  assert.ok(leftChanged > 50, `expected left grazing edge pixels on ior=1.0 cylinder, got ${leftChanged}`);
  assert.ok(rightChanged > 50, `expected right grazing edge pixels (no scanline freeze), got ${rightChanged}`);
});

test('ArenaStudioRenderer procedural surface finishes modulate pixel variance and respect finishAxis', () => {
  const plateRaw = studioPreviewMeshesFromBreps([createBoxBrep(40, 40, 6)])[0];
  const shiftPos = new Float32Array(plateRaw.positions.length);
  for (let i = 0; i < plateRaw.positions.length; i += 3) {
    shiftPos[i] = plateRaw.positions[i] - 20;
    shiftPos[i + 1] = plateRaw.positions[i + 1] - 20;
    shiftPos[i + 2] = plateRaw.positions[i + 2] - 3;
  }
  const basePlate = { ...plateRaw, positions: shiftPos, color: [0.35, 0.38, 0.42] as const, metallic: 0.6, roughness: 0.38 };

  const interiorStd = (rgba: Uint8ClampedArray, w: number, h: number) => {
    const vals: number[] = [];
    const x0 = Math.floor(w * 0.38);
    const x1 = Math.floor(w * 0.62);
    const y0 = Math.floor(h * 0.38);
    const y1 = Math.floor(h * 0.62);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const o = (y * w + x) * 4;
        vals.push(0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]);
      }
    }
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const variance = vals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / vals.length;
    return Math.sqrt(variance);
  };

  const view = { width: 240, height: 180, ssaa: 1 as const, azimuth: 0, elevation: Math.PI / 2 - 1e-4, edges: false, theme: 'light' as const };
  const plainStd = interiorStd(renderStudioPreviewRgba([basePlate], view).rgba, view.width, view.height);

  for (const finish of ['knurled', 'brushed_metal', 'leather_grain', 'bead_blasted', 'carbon_weave', 'cast_grain', 'wire_mesh'] as const) {
    const res = renderStudioPreviewRgba([{ ...basePlate, finish, finishStrength: 0.9 }], view);
    const std = interiorStd(res.rgba, view.width, view.height);
    assert.ok(std > plainStd + 1.0, `expected finish="${finish}" std (${std.toFixed(2)}) > plain (${plainStd.toFixed(2)}) + 1.0`);
  }

  // straight_knurl on a Z-axis cylinder respects finishAxis ([0, 0, 1] vs [0, 1, 0]).
  const cylRaw = studioPreviewMeshesFromBreps([createCylinderBrep(10, 18, { center: [0, 0, -9] })])[0];
  const cylBase = { ...cylRaw, color: [0.45, 0.48, 0.52] as const, metallic: 0.9, roughness: 0.28 };
  const cylView = { width: 240, height: 180, ssaa: 1 as const, azimuth: 0.15, elevation: 0.12, edges: false, theme: 'light' as const };
  const plainCyl = renderStudioPreviewRgba([cylBase], cylView);
  const knurlZ = renderStudioPreviewRgba([{ ...cylBase, finish: 'straight_knurl', finishAxis: [0, 0, 1], finishScale: 0.95, finishStrength: 0.9 }], cylView);
  const knurlY = renderStudioPreviewRgba([{ ...cylBase, finish: 'straight_knurl', finishAxis: [0, 1, 0], finishScale: 0.95, finishStrength: 0.9 }], cylView);

  const horizGrad = (rgba: Uint8ClampedArray, w: number, h: number) => {
    let sum = 0;
    let count = 0;
    const x0 = Math.floor(w * 0.4);
    const x1 = Math.floor(w * 0.6);
    const y0 = Math.floor(h * 0.35);
    const y1 = Math.floor(h * 0.65);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x < x1; x++) {
        const o0 = (y * w + x) * 4;
        const o1 = (y * w + x + 1) * 4;
        sum += Math.abs(rgba[o1] - rgba[o0]);
        count++;
      }
    }
    return sum / count;
  };

  assert.ok(
    horizGrad(knurlZ.rgba, cylView.width, cylView.height) > horizGrad(plainCyl.rgba, cylView.width, cylView.height) + 4.0,
    `expected straight_knurl on Z cylinder to produce crisp axial ribs (knurl=${horizGrad(knurlZ.rgba, cylView.width, cylView.height).toFixed(2)}, plain=${horizGrad(plainCyl.rgba, cylView.width, cylView.height).toFixed(2)})`,
  );
  let diffYZ = 0;
  for (let i = 0; i < knurlY.rgba.length; i += 4) {
    diffYZ += Math.abs(knurlY.rgba[i] - knurlZ.rgba[i]);
  }
  assert.ok(diffYZ > 5000, `expected straight_knurl finishAxis Y vs Z to differ visibly (diff=${diffYZ})`);
});

test('CPU studio PBR parity: wood_grain all axes, turned concentric butterfly, seam-free brushed_metal, mirror chrome contrast, emissive through glass, AR sapphire, and frosted LED glow (#5891, #5843, #5834, #5824)', () => {
  const plateRaw = studioPreviewMeshesFromBreps([createBoxBrep(80, 80, 12)])[0];
  const centeredPlate = (() => {
    const pos = new Float32Array(plateRaw.positions.length);
    for (let i = 0; i < plateRaw.positions.length; i += 3) {
      pos[i] = plateRaw.positions[i] - 40;
      pos[i + 1] = plateRaw.positions[i + 1] - 40;
      pos[i + 2] = plateRaw.positions[i + 2] - 6;
    }
    return { ...plateRaw, positions: pos };
  })();

  const lumaStdRegion = (rgba: Uint8ClampedArray, w: number, x0: number, y0: number, x1: number, y1: number) => {
    const vals: number[] = [];
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const o = (y * w + x) * 4;
        vals.push(0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]);
      }
    }
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const variance = vals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / vals.length;
    return { mean, std: Math.sqrt(variance) };
  };

  // 1. #5891/#5843 wood_grain renders real 3D growth-ring grain along X, Y, and Z axes (not flat monochrome).
  const topView = { width: 200, height: 200, ssaa: 1 as const, azimuth: 0, elevation: Math.PI / 2 - 1e-4, edges: false, theme: 'light' as const };
  const plainWalnut = { ...centeredPlate, color: [0.11, 0.042, 0.015] as const, metallic: 0.02, roughness: 0.50, clearcoat: 0.25 };
  const plainWoodStats = lumaStdRegion(renderStudioPreviewRgba([plainWalnut], topView).rgba, 200, 60, 60, 140, 140);
  for (const axis of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const) {
    const grained = renderStudioPreviewRgba(
      [{ ...plainWalnut, finish: 'wood_grain', finishScale: 1.5, finishStrength: 0.85, finishAxis: axis }],
      topView,
    );
    const stats = lumaStdRegion(grained.rgba, 200, 60, 60, 140, 140);
    assert.ok(
      stats.std > plainWoodStats.std + 4.0,
      `expected wood_grain axis=${axis.join(',')} std (${stats.std.toFixed(2)}) > plain (${plainWoodStats.std.toFixed(2)}) + 4.0`,
    );
  }

  // 2. #5891 brushed_metal flat top face has zero diagonal brightness step between its two triangles.
  const isoView = { width: 240, height: 180, ssaa: 1 as const, azimuth: -Math.PI * 0.25, elevation: 0.55, edges: false, theme: 'light' as const };
  const brushedFlat = renderStudioPreviewRgba(
    [{ ...centeredPlate, color: [0.026, 0.031, 0.038] as const, metallic: 0.84, roughness: 0.34, finish: 'brushed_metal', finishScale: 1.2, finishStrength: 0.72, finishAxis: [0, 1, 0] }],
    isoView,
  );
  // Compare two symmetric patches across the top-face diagonal (top-left vs bottom-right of center).
  const upperTri = lumaStdRegion(brushedFlat.rgba, 240, 108, 72, 118, 82);
  const lowerTri = lumaStdRegion(brushedFlat.rgba, 240, 122, 84, 132, 94);
  assert.ok(
    Math.abs(upperTri.mean - lowerTri.mean) < 6.0,
    `expected seam-free flat brushed_metal top face (upper=${upperTri.mean.toFixed(2)}, lower=${lowerTri.mean.toFixed(2)})`,
  );

  // 3. #5834 finish=turned produces concentric lathe groove + anisotropic sheen contrast on circular brass face.
  const knobCyl = studioPreviewMeshesFromBreps([createCylinderBrep(14, 12, { center: [0, 0, -6] })])[0];
  const plainBrass = { ...knobCyl, color: [0.66, 0.43, 0.08] as const, metallic: 0.94, roughness: 0.20 };
  const plainBrassStats = lumaStdRegion(renderStudioPreviewRgba([plainBrass], topView).rgba, 200, 65, 65, 135, 135);
  const turnedBrass = renderStudioPreviewRgba(
    [{ ...plainBrass, finish: 'turned', finishScale: 0.4, finishStrength: 0.85, finishAxis: [0, 0, 1] }],
    topView,
  );
  const turnedStats = lumaStdRegion(turnedBrass.rgba, 200, 65, 65, 135, 135);
  assert.ok(
    turnedStats.std > plainBrassStats.std + 4.0,
    `expected finish=turned std (${turnedStats.std.toFixed(2)}) > plain (${plainBrassStats.std.toFixed(2)}) + 4.0`,
  );

  // 4. #5843 mirror chrome (metalness=1, roughness=0.03) exhibits high-contrast studio reflection bands vs matte ceramic.
  const sideView = { width: 200, height: 160, ssaa: 1 as const, azimuth: 0, elevation: 0.05, edges: false, theme: 'light' as const };
  const ceramicCyl = { ...knobCyl, color: [0.85, 0.88, 0.92] as const, metallic: 0.0, roughness: 0.55 };
  const chromeCyl = { ...knobCyl, color: [0.85, 0.88, 0.92] as const, metallic: 1.0, roughness: 0.03 };
  const ceramicStats = lumaStdRegion(renderStudioPreviewRgba([ceramicCyl], sideView).rgba, 200, 62, 62, 138, 98);
  const chromeStats = lumaStdRegion(renderStudioPreviewRgba([chromeCyl], sideView).rgba, 200, 62, 62, 138, 98);
  assert.ok(
    chromeStats.std > ceramicStats.std + 12.0,
    `expected mirror chrome reflection contrast std (${chromeStats.std.toFixed(2)}) > ceramic (${ceramicStats.std.toFixed(2)}) + 12.0`,
  );

  // 5. #5891 & #5824: emissive filament stays brightly luminous behind glass, and AR sapphire preserves dark dial contrast.
  const darkDial = { ...centeredPlate, color: [0.008, 0.010, 0.015] as const, metallic: 0.35, roughness: 0.38 };
  const sapphireLens = {
    ...studioPreviewMeshesFromBreps([createCylinderBrep(26, 2, { center: [0, 0, 7] })])[0],
    color: [0.85, 0.91, 1.0] as const,
    metallic: 0.0,
    roughness: 0.03,
    transmission: 0.88,
    ior: 1.77,
  };
  const dialUnderSapphire = renderStudioPreviewRgba([darkDial, sapphireLens], topView);
  const dialCenter = lumaStdRegion(dialUnderSapphire.rgba, 200, 88, 88, 112, 112);
  assert.ok(
    dialCenter.mean < 95,
    `expected dark dial under AR sapphire to avoid chalky gray washout (mean luma=${dialCenter.mean.toFixed(1)} < 95)`,
  );

  const glowingCore = {
    ...studioPreviewMeshesFromBreps([createCylinderBrep(4, 10, { center: [0, 0, -5] })])[0],
    color: [1.0, 0.20, 0.01] as const,
    emissive: [1.0, 0.20, 0.01] as const,
    emissiveStrength: 10,
    metallic: 0,
    roughness: 0.2,
  };
  const glassTube = {
    ...studioPreviewMeshesFromBreps([createCylinderBrep(12, 18, { center: [0, 0, -9] })])[0],
    color: [0.72, 0.88, 1.0] as const,
    metallic: 0.02,
    roughness: 0.04,
    transmission: 0.88,
    ior: 1.52,
    clearcoat: 0.9,
  };
  const litTube = renderStudioPreviewRgba([glowingCore, glassTube], sideView);
  const filStats = lumaStdRegion(litTube.rgba, 200, 94, 72, 106, 88);
  assert.ok(
    filStats.mean > 155,
    `expected glowing emissive filament through glass to stay luminous (mean luma=${filStats.mean.toFixed(1)} > 155)`,
  );
  // Also verify peak red channel stays saturated orange (not hue-shifted to pale yellow, #5968).
  let filR = 0;
  let filG = 0;
  let filN = 0;
  for (let y = 72; y <= 88; y++) {
    for (let x = 94; x <= 106; x++) {
      const o = (y * 200 + x) * 4;
      filR += litTube.rgba[o];
      filG += litTube.rgba[o + 1];
      filN++;
    }
  }
  assert.ok(filR / filN > 235, `expected glowing orange filament red channel > 235, got ${(filR / filN).toFixed(1)}`);
  assert.ok(
    filR / filN - filG / filN > 70,
    `expected glowing orange filament to preserve orange hue R - G > 70, got R=${(filR / filN).toFixed(1)} G=${(filG / filN).toFixed(1)}`,
  );
});

test('clipMeshWithSectionCap builds watertight solid & annular-hole caps, preserves faceOfVertex, and renders solid cutaway + painted faces (#5935)', () => {
  // 1. Solid 60x60x30 box centered on X/Y, z in [0, 30], cut at y = 0 keeping y <= 0 (normal = [0, -1, 0]).
  const boxBrep = createBoxBrep(60, 60, 30);
  const [rawBox] = studioPreviewMeshesFromBreps([boxBrep]);
  const shiftedBoxPos = new Float32Array(rawBox.positions.length);
  for (let i = 0; i < rawBox.positions.length; i += 3) {
    shiftedBoxPos[i] = rawBox.positions[i] - 30;
    shiftedBoxPos[i + 1] = rawBox.positions[i + 1] - 30;
    shiftedBoxPos[i + 2] = rawBox.positions[i + 2];
  }
  const boxMesh = { ...rawBox, positions: shiftedBoxPos };

  // Build explicit per-vertex faceOfVertex from faceRanges so each face has a distinct ID.
  const vCount = boxMesh.positions.length / 3;
  const boxFov = new Int32Array(vCount);
  for (const fr of boxMesh.faceRanges ?? []) {
    for (let k = fr.indexOffset; k < fr.indexOffset + fr.indexCount; k++) {
      boxFov[boxMesh.indices[k]] = fr.faceIndex;
    }
  }
  const distinctBefore = new Set(boxFov);
  assert.ok(distinctBefore.size >= 6, `expected >= 6 distinct face IDs on box, got ${distinctBefore.size}`);

  const secPlane = { normal: [0, -1, 0] as const, offset: 0 };
  const clippedBox = clipMeshWithSectionCap({ ...boxMesh, faceOfVertex: boxFov }, secPlane);

  // Preserves multiple distinct face IDs (never reset to all-zeros).
  const distinctAfter = new Set(clippedBox.faceOfVertex);
  assert.ok(distinctAfter.size >= 5, `expected >= 5 preserved face IDs after clipping, got ${distinctAfter.size}`);

  // Cap geometry is watertight, faces +Y (-section.normal), and matches exact 60x30 = 1800 mm^2 area.
  assert.ok(clippedBox.cap.triangleCount >= 2, `expected >= 2 cap triangles, got ${clippedBox.cap.triangleCount}`);
  let capArea = 0;
  for (let t = 0; t + 2 < clippedBox.cap.indices.length; t += 3) {
    const a = clippedBox.cap.indices[t] * 3;
    const b = clippedBox.cap.indices[t + 1] * 3;
    const c = clippedBox.cap.indices[t + 2] * 3;
    const e1x = clippedBox.cap.positions[b] - clippedBox.cap.positions[a];
    const e1y = clippedBox.cap.positions[b + 1] - clippedBox.cap.positions[a + 1];
    const e1z = clippedBox.cap.positions[b + 2] - clippedBox.cap.positions[a + 2];
    const e2x = clippedBox.cap.positions[c] - clippedBox.cap.positions[a];
    const e2y = clippedBox.cap.positions[c + 1] - clippedBox.cap.positions[a + 1];
    const e2z = clippedBox.cap.positions[c + 2] - clippedBox.cap.positions[a + 2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    assert.ok(cy > 0, `expected cap triangle signed normal along +Y > 0, got cy=${cy}`);
    capArea += 0.5 * Math.hypot(cx, cy, cz);
  }
  assert.ok(Math.abs(capArea - 1800) < 1e-2, `expected solid box cap area 1800 mm^2, got ${capArea.toFixed(4)}`);

  // 2. Hollow tube (annulus: outer R=20, inner R=12) cut horizontally at z=10 must preserve inner hole (area ~ pi*(400-144) = 804.25).
  const outerCyl = createCylinderBrep(20, 20, { center: [0, 0, 0] });
  const innerCyl = createCylinderBrep(12, 24, { center: [0, 0, -2] });
  const tubeBrep = booleanAnalytic(outerCyl, innerCyl, 'difference');
  const [tubeMesh] = studioPreviewMeshesFromBreps([tubeBrep]);
  const clippedTube = clipMeshWithSectionCap(tubeMesh, { normal: [0, 0, -1], offset: -10 }); // Keeps z <= 10
  assert.ok(clippedTube.cap.loopCount >= 2, `expected >= 2 cut loops (outer + inner hole), got ${clippedTube.cap.loopCount}`);
  let tubeCapArea = 0;
  for (let t = 0; t + 2 < clippedTube.cap.indices.length; t += 3) {
    const a = clippedTube.cap.indices[t] * 3;
    const b = clippedTube.cap.indices[t + 1] * 3;
    const c = clippedTube.cap.indices[t + 2] * 3;
    const e1x = clippedTube.cap.positions[b] - clippedTube.cap.positions[a];
    const e1y = clippedTube.cap.positions[b + 1] - clippedTube.cap.positions[a + 1];
    const e1z = clippedTube.cap.positions[b + 2] - clippedTube.cap.positions[a + 2];
    const e2x = clippedTube.cap.positions[c] - clippedTube.cap.positions[a];
    const e2y = clippedTube.cap.positions[c + 1] - clippedTube.cap.positions[a + 1];
    const e2z = clippedTube.cap.positions[c + 2] - clippedTube.cap.positions[a + 2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    assert.ok(cz > 0, `expected horizontal tube cap normal along +Z > 0, got cz=${cz}`);
    tubeCapArea += 0.5 * Math.hypot(cx, cy, cz);
  }
  const exactAnnulus = Math.PI * (20 * 20 - 12 * 12);
  assert.ok(
    Math.abs(tubeCapArea - exactAnnulus) / exactAnnulus < 0.04,
    `expected annular cap area ~${exactAnnulus.toFixed(1)} (hole NOT filled solid), got ${tubeCapArea.toFixed(1)}`,
  );

  // 3. Multi-material painted body (black sides + brass top sharing bodyId=1) renders BOTH solid gold section cap AND brass top!
  const topTriIdx: number[] = [];
  const otherTriIdx: number[] = [];
  for (let t = 0; t + 2 < boxMesh.indices.length; t += 3) {
    const i0 = boxMesh.indices[t];
    const i1 = boxMesh.indices[t + 1];
    const i2 = boxMesh.indices[t + 2];
    const avgZ = (boxMesh.positions[i0 * 3 + 2] + boxMesh.positions[i1 * 3 + 2] + boxMesh.positions[i2 * 3 + 2]) / 3;
    if (avgZ > 29.9) topTriIdx.push(i0, i1, i2);
    else otherTriIdx.push(i0, i1, i2);
  }
  const bodyBlack = {
    positions: boxMesh.positions,
    indices: new Uint32Array(otherTriIdx),
    faceOfVertex: boxFov,
    color: [0.008, 0.008, 0.009] as const,
    metallic: 0.7,
    roughness: 0.32,
    bodyId: 1,
  };
  const topBrass = {
    positions: boxMesh.positions,
    indices: new Uint32Array(topTriIdx),
    faceOfVertex: boxFov,
    color: [0.42, 0.24, 0.08] as const,
    metallic: 0.88,
    roughness: 0.22,
    bodyId: 1,
  };
  const cutRender = renderStudioPreviewRgba([bodyBlack, topBrass], {
    width: 240,
    height: 180,
    ssaa: 1,
    theme: 'light',
    azimuth: Math.PI * 0.25,
    elevation: 0.45,
    section: { normal: [0, -1, 0], offset: 0, capColor: [0.916, 0.493, 0.039] },
  });
  let goldCapPx = 0;
  let brassTopPx = 0;
  for (let i = 0; i < cutRender.rgba.length; i += 4) {
    const r = cutRender.rgba[i];
    const g = cutRender.rgba[i + 1];
    const b = cutRender.rgba[i + 2];
    if (r > 155 && g > 110 && b < 65 && r - b > 100) goldCapPx++;
    else if (r > 130 && g > 95 && b >= 65 && r > g && g > b && r - b > 30) brassTopPx++;
  }
  assert.ok(goldCapPx > 800, `expected visible watertight gold section cap (> 800 px), got ${goldCapPx}`);
  assert.ok(brassTopPx > 600, `expected preserved painted brass top (> 600 px), got ${brassTopPx}`);

  // 4. Non-finite / zero-normal plane guard does not throw or produce NaN.
  const degenerate = clipMeshWithSectionCap(boxMesh, { normal: [0, 0, 0], offset: Number.NaN });
  assert.equal(degenerate.cap.triangleCount, 0);
  assert.equal(degenerate.indices.length, boxMesh.indices.length);

  // 5. Inverted-winding hollow box (20x20 outer minus 10x10 inner cavity -> exact annulus area 300, 8 tris)
  //    and inverted-winding hollow tube (R=20 minus R=14) must orient outer CCW & inner CW via even-odd parity.
  const flipWinding = (m: typeof boxMesh) => {
    const flipped = new Uint32Array(m.indices.length);
    for (let t = 0; t + 2 < m.indices.length; t += 3) {
      flipped[t] = m.indices[t];
      flipped[t + 1] = m.indices[t + 2];
      flipped[t + 2] = m.indices[t + 1];
    }
    return { ...m, indices: flipped };
  };
  const capAreaAndNormalZ = (cap: ReturnType<typeof clipMeshWithSectionCap>['cap']) => {
    let area = 0;
    for (let t = 0; t + 2 < cap.indices.length; t += 3) {
      const a = cap.indices[t] * 3;
      const b = cap.indices[t + 1] * 3;
      const c = cap.indices[t + 2] * 3;
      const e1x = cap.positions[b] - cap.positions[a];
      const e1y = cap.positions[b + 1] - cap.positions[a + 1];
      const e1z = cap.positions[b + 2] - cap.positions[a + 2];
      const e2x = cap.positions[c] - cap.positions[a];
      const e2y = cap.positions[c + 1] - cap.positions[a + 1];
      const e2z = cap.positions[c + 2] - cap.positions[a + 2];
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      assert.ok(cz > 0, `expected +Z cap normal, got cz=${cz}`);
      area += 0.5 * Math.hypot(cx, cy, cz);
    }
    return area;
  };

  const shiftBrepPos = (m: typeof boxMesh, dx: number, dy: number, dz: number) => {
    const p = new Float32Array(m.positions.length);
    for (let i = 0; i < m.positions.length; i += 3) {
      p[i] = m.positions[i] + dx;
      p[i + 1] = m.positions[i + 1] + dy;
      p[i + 2] = m.positions[i + 2] + dz;
    }
    return { ...m, positions: p };
  };
  const hollowSqBrep = booleanAnalytic(
    createBoxBrep(20, 20, 20),
    createBoxBrep(10, 10, 24, { origin: [5, 5, -2] }),
    'difference',
  );
  const [hollowSqMesh] = studioPreviewMeshesFromBreps([hollowSqBrep]);
  const invHollowSq = clipMeshWithSectionCap(flipWinding(hollowSqMesh), { normal: [0, 0, -1], offset: -10 });
  assert.equal(invHollowSq.cap.loopCount, 2, `expected 2 loops on inverted hollow box, got ${invHollowSq.cap.loopCount}`);
  assert.equal(invHollowSq.cap.triangleCount, 8, `expected 8 cap triangles on inverted hollow box, got ${invHollowSq.cap.triangleCount}`);
  const invSqArea = capAreaAndNormalZ(invHollowSq.cap);
  assert.ok(Math.abs(invSqArea - 300) < 1e-2, `expected inverted hollow box cap area 300, got ${invSqArea.toFixed(4)}`);

  const tube14Brep = booleanAnalytic(
    createCylinderBrep(20, 20, { center: [0, 0, 0] }),
    createCylinderBrep(14, 24, { center: [0, 0, -2] }),
    'difference',
  );
  const [tube14Mesh] = studioPreviewMeshesFromBreps([tube14Brep]);
  const invTube14 = clipMeshWithSectionCap(flipWinding(tube14Mesh), { normal: [0, 0, -1], offset: -10 });
  const expectedTube14 = Math.PI * (20 * 20 - 14 * 14);
  const invTube14Area = capAreaAndNormalZ(invTube14.cap);
  assert.ok(
    Math.abs(invTube14Area - expectedTube14) / expectedTube14 < 0.04,
    `expected inverted hollow tube cap area ~${expectedTube14.toFixed(1)}, got ${invTube14Area.toFixed(1)}`,
  );

  // 6. Coplanar box top at Z=10 (kept), stepped shelf at Z=10 (shelf top kept + pillar capped cleanly),
  //    and removed upper box resting on Z=10 (coplanar bottom face dropped with zero ghost triangles).
  const [boxZ10] = studioPreviewMeshesFromBreps([createBoxBrep(20, 20, 10)]);
  const cutCoplanarTop = clipMeshWithSectionCap(boxZ10, { normal: [0, 0, -1], offset: -10 });
  assert.equal(cutCoplanarTop.cap.triangleCount, 0, 'coplanar box top flush with Z=10 needs no cap');
  let keptTopTris = 0;
  for (let t = 0; t + 2 < cutCoplanarTop.indices.length; t += 3) {
    const z0 = cutCoplanarTop.positions[cutCoplanarTop.indices[t] * 3 + 2];
    const z1 = cutCoplanarTop.positions[cutCoplanarTop.indices[t + 1] * 3 + 2];
    const z2 = cutCoplanarTop.positions[cutCoplanarTop.indices[t + 2] * 3 + 2];
    if (Math.abs(z0 - 10) < 1e-4 && Math.abs(z1 - 10) < 1e-4 && Math.abs(z2 - 10) < 1e-4) keptTopTris++;
  }
  assert.ok(keptTopTris >= 2, `expected coplanar box top at Z=10 to be preserved (>= 2 tris), got ${keptTopTris}`);

  const removedUpperBox = shiftBrepPos(boxZ10, 0, 0, 10); // z in [10, 20]
  const cutRemovedUpper = clipMeshWithSectionCap(removedUpperBox, { normal: [0, 0, -1], offset: -10 });
  assert.equal(cutRemovedUpper.indices.length, 0, 'removed upper box coplanar bottom at Z=10 must be dropped');
  assert.equal(cutRemovedUpper.cap.triangleCount, 0);

  const steppedShelfBrep = booleanAnalytic(
    createBoxBrep(20, 20, 10),
    createBoxBrep(10, 20, 20, { origin: [10, 0, 0] }),
    'union',
  );
  const [steppedShelfMesh] = studioPreviewMeshesFromBreps([steppedShelfBrep]);
  const cutSteppedShelf = clipMeshWithSectionCap(steppedShelfMesh, { normal: [0, 0, -1], offset: -10 });
  const steppedCapArea = capAreaAndNormalZ(cutSteppedShelf.cap);
  assert.ok(
    Math.abs(steppedCapArea - 200) < 1e-2,
    `expected stepped-shelf-Z10 pillar cap area 200 mm^2 (no overlap with Z=10 shelf), got ${steppedCapArea.toFixed(4)}`,
  );

  // 7. toneMapHdrRgb guards Infinity/NaN channels cleanly without NaN or zeroed output.
  const hdrOut = { r: 0, g: 0, b: 0 };
  toneMapHdrRgb(Number.POSITIVE_INFINITY, 1, 0, hdrOut);
  assert.equal(hdrOut.r, 255, `expected Infinity red channel -> 255, got ${hdrOut.r}`);
  assert.ok(Number.isFinite(hdrOut.g) && hdrOut.g >= 100, `expected finite green channel >= 100, got ${hdrOut.g}`);
  assert.equal(hdrOut.b, 0, `expected zero blue channel -> 0, got ${hdrOut.b}`);
  toneMapHdrRgb(Number.NaN, Number.NEGATIVE_INFINITY, 0.5, hdrOut);
  assert.equal(hdrOut.r, 0);
  assert.equal(hdrOut.g, 0);
  assert.ok(hdrOut.b > 120 && hdrOut.b < 255);
});

test('CPU studio PBR contrast: walnut_oiled grain, chrome_mirror reflections, vivid orange emissive chroma, and glossy black ceramic vs matte rubber (#5933, #5929)', () => {
  const regionStats = (rgba: Uint8ClampedArray, w: number, x0: number, y0: number, x1: number, y1: number) => {
    let n = 0;
    let lSum = 0;
    let lSq = 0;
    let lMin = 255;
    let lMax = 0;
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const o = (y * w + x) * 4;
        const r = rgba[o];
        const g = rgba[o + 1];
        const b = rgba[o + 2];
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        n++;
        rSum += r;
        gSum += g;
        bSum += b;
        lSum += l;
        lSq += l * l;
        if (l < lMin) lMin = l;
        if (l > lMax) lMax = l;
      }
    }
    const mean = lSum / Math.max(1, n);
    return {
      mean,
      std: Math.sqrt(Math.max(0, lSq / Math.max(1, n) - mean * mean)),
      min: lMin,
      max: lMax,
      range: lMax - lMin,
      rMean: rSum / Math.max(1, n),
      gMean: gSum / Math.max(1, n),
      bMean: bSum / Math.max(1, n),
    };
  };

  // 1. #5933 walnut_oiled (#381606 -> linear [0.0395, 0.0080, 0.0018]) on 160x120x44 cabinet without explicit finishAxis
  //    renders crisp longitudinal grain on top AND readable end-grain on vertical side (not flat monochrome).
  const cabRaw = studioPreviewMeshesFromBreps([createBoxBrep(160, 120, 44)])[0];
  const cabPos = new Float32Array(cabRaw.positions.length);
  for (let i = 0; i < cabRaw.positions.length; i += 3) {
    cabPos[i] = cabRaw.positions[i] - 80;
    cabPos[i + 1] = cabRaw.positions[i + 1] - 60;
    cabPos[i + 2] = cabRaw.positions[i + 2] - 22;
  }
  const walnutMesh = {
    ...cabRaw,
    positions: cabPos,
    color: [0.0395, 0.0080, 0.0018] as const,
    metallic: 0.0,
    roughness: 0.58,
    finish: 'wood_grain',
    finishScale: 1.5,
    finishStrength: 0.92,
  };
  const walnutTop = renderStudioPreviewRgba([walnutMesh], {
    width: 240,
    height: 180,
    ssaa: 1,
    azimuth: 0,
    elevation: Math.PI / 2 - 1e-4,
    edges: false,
    theme: 'light',
  });
  const walnutSide = renderStudioPreviewRgba([walnutMesh], {
    width: 240,
    height: 180,
    ssaa: 1,
    azimuth: 0,
    elevation: 0.02,
    edges: false,
    theme: 'light',
  });
  const wTopStats = regionStats(walnutTop.rgba, 240, 75, 55, 165, 125);
  const wSideStats = regionStats(walnutSide.rgba, 240, 65, 72, 175, 108);
  assert.ok(wTopStats.std > 14, `expected walnut_oiled top grain std > 14, got ${wTopStats.std.toFixed(2)}`);
  assert.ok(wSideStats.std > 8, `expected walnut_oiled side grain std > 8, got ${wSideStats.std.toFixed(2)}`);

  // 2. #5933 chrome_mirror on box shows high-contrast reflection gradient (not uniform matte gray).
  const chromeBox = {
    ...cabRaw,
    positions: cabPos,
    color: [0.78, 0.80, 0.83] as const,
    metallic: 0.98,
    roughness: 0.05,
  };
  const chromeFront = renderStudioPreviewRgba([chromeBox], {
    width: 240,
    height: 180,
    ssaa: 1,
    azimuth: -Math.PI * 0.25,
    elevation: 0.45,
    edges: false,
    theme: 'light',
  });
  const chStats = regionStats(chromeFront.rgba, 240, 70, 55, 170, 125);
  assert.ok(chStats.range > 70, `expected chrome_mirror reflection range > 70, got ${chStats.range.toFixed(1)}`);

  // 3. #5933 emissive "#ff7a14" at emissiveStrength=8.0 preserves vivid orange chroma (not clipped to lemon yellow G~235).
  const filRaw = studioPreviewMeshesFromBreps([createCylinderBrep(4, 24, { center: [0, 0, -12] })])[0];
  const emMesh = {
    ...filRaw,
    color: [1.0, 0.26, 0.017] as const,
    emissive: [1.0, 0.194, 0.007] as const,
    emissiveStrength: 8.0,
    metallic: 0,
    roughness: 0.25,
  };
  const emRes = renderStudioPreviewRgba([emMesh], {
    width: 160,
    height: 160,
    ssaa: 1,
    azimuth: 0,
    elevation: 0.05,
    edges: false,
    theme: 'light',
  });
  const emCore = regionStats(emRes.rgba, 160, 75, 65, 85, 95);
  assert.ok(emCore.rMean > 240, `expected vivid orange emissive R > 240, got ${emCore.rMean.toFixed(1)}`);
  assert.ok(
    emCore.rMean - emCore.gMean > 45,
    `expected orange emissive R - G > 45 (not desaturated yellow), got R=${emCore.rMean.toFixed(1)} G=${emCore.gMean.toFixed(1)}`,
  );
  assert.ok(emCore.bMean < 75, `expected orange emissive B < 75 (saturated), got ${emCore.bMean.toFixed(1)}`);

  // 4. #5929 glossy black ceramic (clearcoat=0.95, roughness=0.08) vs matte rubber (roughness=0.88, clearcoat=0):
  //    glossy black ceramic exhibits strong specular peak & luminance contrast vs broad dark matte rubber.
  const cylRaw = studioPreviewMeshesFromBreps([createCylinderBrep(13, 22, { center: [0, 0, -11] })])[0];
  const ceramicCyl = {
    ...cylRaw,
    color: [0.0056, 0.0068, 0.0085] as const,
    metallic: 0.0,
    roughness: 0.08,
    clearcoat: 0.95,
  };
  const rubberCyl = {
    ...cylRaw,
    color: [0.0068, 0.0079, 0.0099] as const,
    metallic: 0.0,
    roughness: 0.88,
    clearcoat: 0.0,
  };
  const compareView = {
    width: 240,
    height: 180,
    ssaa: 1 as const,
    azimuth: -Math.PI * 0.25,
    elevation: 0.32,
    edges: false,
    groundShadow: false,
    theme: 'light' as const,
  };
  const cerRes = renderStudioPreviewRgba([ceramicCyl], compareView);
  const rubRes = renderStudioPreviewRgba([rubberCyl], compareView);
  const cerStats = regionStats(cerRes.rgba, 240, 88, 72, 152, 128);
  const rubStats = regionStats(rubRes.rgba, 240, 88, 72, 152, 128);
  assert.ok(
    cerStats.max > rubStats.max * 3.0,
    `expected glossy black ceramic peak (${cerStats.max.toFixed(1)}) > 3x matte rubber (${rubStats.max.toFixed(1)})`,
  );
  assert.ok(
    cerStats.std > rubStats.std * 4.0,
    `expected glossy black ceramic specular contrast std (${cerStats.std.toFixed(1)}) > 4x matte rubber (${rubStats.std.toFixed(1)})`,
  );
});

test('CPU studio wave-3 regressions: smooth curved revolve shading (#5980), orthographic projection (#5973), horizontal finish_axis auto-inference (#5976), zero chrome bloom halo (#5974), and light-theme glass rim + orange emissive hue (#5968)', () => {
  // Helper: build a smooth revolved vase mesh around Z with exact analytic surface normals.
  const buildSmoothVaseMesh = (uSegs = 28, vSegs = 20) => {
    const pos: number[] = [];
    const nor: number[] = [];
    const ind: number[] = [];
    const fov: number[] = [];
    const rOf = (t: number) => 30 + 26 * Math.sin(Math.PI * t * 0.85 + 0.25);
    const drOf = (t: number) => 26 * Math.PI * 0.85 * Math.cos(Math.PI * t * 0.85 + 0.25);
    const h = 110;
    for (let iv = 0; iv <= vSegs; iv++) {
      const t = iv / vSegs;
      const r = rOf(t);
      const dr = drOf(t);
      const z = 10 + h * t;
      // Tangent along meridian is (dr, h); outward radial normal in (r, z) is (h, -dr) normalized.
      const mLen = Math.hypot(h, dr);
      const nr = h / mLen;
      const nz = -dr / mLen;
      for (let iu = 0; iu <= uSegs; iu++) {
        const th = (2 * Math.PI * iu) / uSegs;
        const c = Math.cos(th);
        const s = Math.sin(th);
        pos.push(r * c, r * s, z);
        nor.push(nr * c, nr * s, nz);
        fov.push(1);
      }
    }
    const stride = uSegs + 1;
    for (let iv = 0; iv < vSegs; iv++) {
      for (let iu = 0; iu < uSegs; iu++) {
        const a = iv * stride + iu;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        ind.push(a, b, d, a, d, c);
      }
    }
    return {
      positions: new Float32Array(pos),
      normals: new Float32Array(nor),
      indices: new Uint32Array(ind),
      faceOfVertex: new Int32Array(fov),
      color: [0.806, 0.775, 0.715] as const,
      metallic: 0,
      roughness: 0.04,
      clearcoat: 1.0,
      bodyId: 1,
    };
  };

  // 1. #5980: smooth curved revolve with edges=true must NOT introduce piecewise-linear cavity facet darkening inside the curved face.
  const vase = buildSmoothVaseMesh();
  const vaseOn = renderStudioPreviewRgba([vase], { width: 240, height: 240, ssaa: 1, azimuth: 0, elevation: 0, edges: true, groundShadow: false });
  const vaseOff = renderStudioPreviewRgba([vase], { width: 240, height: 240, ssaa: 1, azimuth: 0, elevation: 0, edges: false, groundShadow: false });
  let maxInteriorDiff = 0;
  let interiorPixels = 0;
  for (let y = 70; y <= 170; y++) {
    for (let x = 90; x <= 150; x++) {
      const o = (y * 240 + x) * 4;
      const d = Math.max(
        Math.abs(vaseOn.rgba[o] - vaseOff.rgba[o]),
        Math.abs(vaseOn.rgba[o + 1] - vaseOff.rgba[o + 1]),
        Math.abs(vaseOn.rgba[o + 2] - vaseOff.rgba[o + 2]),
      );
      if (d > maxInteriorDiff) maxInteriorDiff = d;
      interiorPixels++;
    }
  }
  assert.ok(interiorPixels > 1000 && maxInteriorDiff <= 2, `expected edges=true on smooth curved revolve to match edges=false inside face (maxInteriorDiff=${maxInteriorDiff})`);

  // 2. #5973: projection='orthographic' projects front & rear aligned cylinders onto identical screen pixels (zero perspective offset).
  const frontCyl = studioPreviewMeshesFromBreps([createCylinderBrep(12, 40, { center: [40, 0, 0] })])[0];
  const rearCyl = studioPreviewMeshesFromBreps([createCylinderBrep(12, 40, { center: [-40, 0, 0] })])[0];
  const orthoFrontOnly = renderStudioPreviewRgba([frontCyl, { ...rearCyl, positions: new Float32Array(rearCyl.positions.map((v, i) => (i % 3 === 0 ? v : v))) }], {
    width: 240,
    height: 180,
    ssaa: 1,
    azimuth: Math.PI, // back view looking along +X
    elevation: 0,
    projection: 'orthographic',
    groundShadow: false,
    includeMask: true,
  });
  const orthoSingle = renderStudioPreviewRgba([rearCyl], {
    width: 240,
    height: 180,
    ssaa: 1,
    azimuth: Math.PI,
    elevation: 0,
    projection: 'orthographic',
    groundShadow: false,
    includeMask: true,
  });
  const perspPair = renderStudioPreviewRgba([frontCyl, rearCyl], {
    width: 240,
    height: 180,
    ssaa: 1,
    azimuth: Math.PI,
    elevation: 0,
    projection: 'perspective',
    fovDeg: 34,
    groundShadow: false,
    includeMask: true,
  });
  // Measure visible silhouette width in pixels: in orthographic back view, both aligned cylinders occupy exact same silhouette,
  // whereas perspective shrinks the farther cylinder so height differs between front and rear!
  const maskBbox = (mask: Uint8ClampedArray, w: number, h: number) => {
    let minX = w, maxX = -1, minY = h, maxY = -1, count = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (mask[(y * w + x) * 4] > 127) {
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    return { minX, maxX, minY, maxY, w: maxX - minX + 1, h: maxY - minY + 1, count };
  };
  const bPair = maskBbox(orthoFrontOnly.mask!, 240, 180);
  const bSingle = maskBbox(orthoSingle.mask!, 240, 180);
  // In orthographic projection, adding an aligned rear cylinder along the view ray produces identical silhouette aspect ratio!
  assert.ok(Math.abs(bPair.w - bSingle.w) <= 1 && Math.abs(bPair.h - bSingle.h) <= 1, `expected orthographic aligned cylinders to overlap identically (pair=${bPair.w}x${bPair.h}, single=${bSingle.w}x${bSingle.h})`);
  // Also verify off-axis aligned cylinders at y=-35 overlap identically in ortho but separate in perspective!
  const offFront = studioPreviewMeshesFromBreps([createCylinderBrep(10, 40, { center: [50, -35, 0] })])[0];
  const offRear = studioPreviewMeshesFromBreps([createCylinderBrep(10, 40, { center: [-50, -35, 0] })])[0];
  const basePlate = studioPreviewMeshesFromBreps([createBoxBrep(140, 140, 10)])[0];
  const shiftedBase = {
    ...basePlate,
    positions: new Float32Array(basePlate.positions.map((v, i) => (i % 3 === 0 ? v - 70 : i % 3 === 1 ? v - 70 : v - 10))),
  };
  const orthoOff = renderStudioPreviewRgba([shiftedBase, offFront, offRear], {
    width: 240, height: 180, ssaa: 1, azimuth: Math.PI, elevation: 0, projection: 'orthographic', groundShadow: false, includeMask: true,
  });
  const perspOff = renderStudioPreviewRgba([shiftedBase, offFront, offRear], {
    width: 240, height: 180, ssaa: 1, azimuth: Math.PI, elevation: 0, projection: 'perspective', fovDeg: 34, groundShadow: false, includeMask: true,
  });
  const orthoSingleOff = renderStudioPreviewRgba([shiftedBase, offRear], {
    width: 240, height: 180, ssaa: 1, azimuth: Math.PI, elevation: 0, projection: 'orthographic', groundShadow: false, includeMask: true,
  });
  let orthoMaskDiff = 0;
  for (let i = 0; i < orthoOff.mask!.length; i += 4) {
    if (orthoOff.mask![i] !== orthoSingleOff.mask![i]) orthoMaskDiff++;
  }
  assert.equal(orthoMaskDiff, 0, `expected zero silhouette mismatch between 1 vs 2 aligned off-axis cylinders in orthographic back view, got ${orthoMaskDiff} differing pixels`);
  assert.ok(perspPair.visiblePixels > 0 && perspOff.visiblePixels > 0);

  // 3. #5976: horizontal X-axis cylinder auto-infers finishAxis=[1,0,0] for turned, straight_knurl, and knurled without explicit finishAxis.
  const cylZ = studioPreviewMeshesFromBreps([createCylinderBrep(14, 16, { center: [0, 0, -8] })])[0];
  const rotZtoX = (m: typeof cylZ) => {
    const p = new Float32Array(m.positions.length);
    for (let i = 0; i < m.positions.length; i += 3) {
      p[i] = m.positions[i + 2];
      p[i + 1] = m.positions[i + 1];
      p[i + 2] = -m.positions[i];
    }
    return { ...m, positions: p };
  };
  const cylX = rotZtoX(cylZ);
  const autoTurnedX = renderStudioPreviewRgba(
    [{ ...cylX, color: [0.66, 0.43, 0.08], metallic: 0.94, roughness: 0.2, finish: 'turned', finishScale: 0.4, finishStrength: 0.85 }],
    { width: 160, height: 160, ssaa: 1, azimuth: 0, elevation: 0, projection: 'orthographic', edges: false, groundShadow: false },
  );
  const explicitTurnedX = renderStudioPreviewRgba(
    [{ ...cylX, color: [0.66, 0.43, 0.08], metallic: 0.94, roughness: 0.2, finish: 'turned', finishScale: 0.4, finishStrength: 0.85, finishAxis: [1, 0, 0] }],
    { width: 160, height: 160, ssaa: 1, azimuth: 0, elevation: 0, projection: 'orthographic', edges: false, groundShadow: false },
  );
  let turnedAutoDiff = 0;
  for (let i = 0; i < autoTurnedX.rgba.length; i += 4) {
    turnedAutoDiff += Math.abs(autoTurnedX.rgba[i] - explicitTurnedX.rgba[i]);
  }
  assert.equal(turnedAutoDiff, 0, `expected horizontal X cylinder finish=turned to auto-infer [1,0,0] identically to explicit finishAxis (diff=${turnedAutoDiff})`);

  const autoKnurlX = renderStudioPreviewRgba(
    [{ ...cylX, color: [0.66, 0.43, 0.08], metallic: 0.94, roughness: 0.24, finish: 'straight_knurl', finishScale: 0.95, finishStrength: 0.8 }],
    { width: 160, height: 160, ssaa: 1, azimuth: -Math.PI / 2, elevation: 0, projection: 'orthographic', edges: false, groundShadow: false },
  );
  const explicitKnurlX = renderStudioPreviewRgba(
    [{ ...cylX, color: [0.66, 0.43, 0.08], metallic: 0.94, roughness: 0.24, finish: 'straight_knurl', finishScale: 0.95, finishStrength: 0.8, finishAxis: [1, 0, 0] }],
    { width: 160, height: 160, ssaa: 1, azimuth: -Math.PI / 2, elevation: 0, projection: 'orthographic', edges: false, groundShadow: false },
  );
  let knurlAutoDiff = 0;
  for (let i = 0; i < autoKnurlX.rgba.length; i += 4) {
    knurlAutoDiff += Math.abs(autoKnurlX.rgba[i] - explicitKnurlX.rgba[i]);
  }
  assert.equal(knurlAutoDiff, 0, `expected horizontal X cylinder finish=straight_knurl to auto-infer [1,0,0] identically to explicit finishAxis (diff=${knurlAutoDiff})`);

  // 4. #5974: chrome_mirror on light theme emits zero #FFFFFF rectangular bloom halo even when an emissive LED is present.
  const chromeBoxRaw = studioPreviewMeshesFromBreps([createBoxBrep(60, 60, 50)])[0];
  const chromeBox = {
    ...chromeBoxRaw,
    positions: new Float32Array(chromeBoxRaw.positions.map((v, i) => (i % 3 === 0 ? v - 10 : i % 3 === 1 ? v - 30 : v))),
    color: [0.85, 0.88, 0.92] as const,
    metallic: 0.98,
    roughness: 0.05,
    bodyId: 1,
  };
  const ledMesh = {
    ...studioPreviewMeshesFromBreps([createCylinderBrep(3, 18, { center: [-60, 0, 10] })])[0],
    color: [1.0, 0.45, 0.05] as const,
    emissive: [1.0, 0.22, 0.01] as const,
    emissiveStrength: 6.0,
    metallic: 0,
    roughness: 0.2,
    bodyId: 2,
  };
  const haloNoLed = renderStudioPreviewRgba([chromeBox], { width: 240, height: 180, ssaa: 1, azimuth: 0, elevation: 0.25, theme: 'light', groundShadow: false });
  const haloWithLed = renderStudioPreviewRgba([chromeBox, ledMesh], { width: 240, height: 180, ssaa: 1, azimuth: 0, elevation: 0.25, theme: 'light', groundShadow: false });
  // Top-right light backdrop pixels immediately adjacent to chrome_mirror must never clip to #FFFFFF!
  let clippedWhiteBg = 0;
  for (let y = 10; y < 55; y++) {
    for (let x = 140; x < 230; x++) {
      const o = (y * 240 + x) * 4;
      if (haloWithLed.rgba[o] === 255 && haloWithLed.rgba[o + 1] === 255 && haloWithLed.rgba[o + 2] === 255) {
        clippedWhiteBg++;
      }
    }
  }
  assert.equal(clippedWhiteBg, 0, `expected zero #FFFFFF clipped halo pixels around chrome_mirror on light theme, got ${clippedWhiteBg}`);
  assert.ok(haloNoLed.visiblePixels > 0);

  // 5. #5968: on light theme, borosilicate_glass exhibits clear grazing-angle cool-slate rim darkening against light backdrop,
  //    and #ff7a18 at emissiveStrength=10 preserves warm orange hue (Hue < 34 deg, not pale yellow).
  const bulbGlass = {
    ...studioPreviewMeshesFromBreps([createCylinderBrep(12, 36, { center: [0, 0, 0] })])[0],
    color: [0.94, 0.98, 1.0] as const,
    metallic: 0,
    roughness: 0.02,
    transmission: 0.98,
    ior: 1.48,
    bodyId: 1,
  };
  const glassLight = renderStudioPreviewRgba([bulbGlass], {
    width: 180, height: 180, ssaa: 1, azimuth: 0, elevation: 0, projection: 'orthographic', theme: 'light', groundShadow: false, includeMask: true,
  });
  // Find left silhouette rim pixel inside glass mask at mid-height (y=90) and compare against light background!
  const midY = 90;
  let leftEdgeX = -1;
  for (let x = 0; x < 180; x++) {
    if (glassLight.mask![(midY * 180 + x) * 4] > 127) {
      leftEdgeX = x;
      break;
    }
  }
  assert.ok(leftEdgeX > 10, `expected glass silhouette edge in mask, got x=${leftEdgeX}`);
  const bgOff = (midY * 180 + 5) * 4;
  const rimOff = (midY * 180 + leftEdgeX + 2) * 4;
  const bgLuma = 0.2126 * glassLight.rgba[bgOff] + 0.7152 * glassLight.rgba[bgOff + 1] + 0.0722 * glassLight.rgba[bgOff + 2];
  const rimLuma = 0.2126 * glassLight.rgba[rimOff] + 0.7152 * glassLight.rgba[rimOff + 1] + 0.0722 * glassLight.rgba[rimOff + 2];
  assert.ok(
    bgLuma - rimLuma >= 22,
    `expected borosilicate_glass grazing rim on light theme to darken visibly vs backdrop (bg=${bgLuma.toFixed(1)}, rim=${rimLuma.toFixed(1)})`,
  );
  assert.ok(
    glassLight.rgba[rimOff + 2] > glassLight.rgba[rimOff],
    `expected borosilicate_glass light-theme rim to have cool-slate blue tint (B=${glassLight.rgba[rimOff + 2]} > R=${glassLight.rgba[rimOff]})`,
  );

  // Pure #ff7a18 linear = [1.0, 0.1946, 0.0091] at emissiveStrength=10 stays rich orange (Hue < 34 deg)
  const orangeFil = {
    ...studioPreviewMeshesFromBreps([createCylinderBrep(4, 24, { center: [0, 0, -12] })])[0],
    color: [1.0, 0.1946, 0.0091] as const,
    emissive: [1.0, 0.1946, 0.0091] as const,
    emissiveStrength: 10.0,
    metallic: 0,
    roughness: 0.2,
    bodyId: 1,
  };
  const orangeRes = renderStudioPreviewRgba([orangeFil], {
    width: 160, height: 160, ssaa: 1, azimuth: 0, elevation: 0, projection: 'orthographic', theme: 'light', edges: false, groundShadow: false,
  });
  const cOff = (80 * 160 + 80) * 4;
  const oR = orangeRes.rgba[cOff];
  const oG = orangeRes.rgba[cOff + 1];
  const oB = orangeRes.rgba[cOff + 2];
  const oHue = 60 * ((oG - oB) / Math.max(1, oR - oB));
  assert.ok(oR >= 245 && oHue < 34, `expected #ff7a18 emissiveStrength=10 to preserve warm orange hue < 34 deg (got RGB=[${oR},${oG},${oB}] hue=${oHue.toFixed(1)} deg)`);

  // 6. Dark-theme emissive bloom must brighten backdrop monotonically with zero dark rectangular moat at bloom tail.
  const darkEmRes = renderStudioPreviewRgba([orangeFil], {
    width: 180, height: 180, ssaa: 1, azimuth: 0, elevation: 0, projection: 'orthographic', theme: 'dark', edges: false, groundShadow: false, includeMask: true,
  });
  const darkPlainRes = renderStudioPreviewRgba(
    [{ ...orangeFil, emissive: undefined, emissiveStrength: 0 }],
    { width: 180, height: 180, ssaa: 1, azimuth: 0, elevation: 0, projection: 'orthographic', theme: 'dark', edges: false, groundShadow: false, includeMask: true },
  );
  let maxBgDarken = 0;
  let maxBgBrighten = 0;
  for (let y = 0; y < 180; y++) {
    for (let x = 0; x < 180; x++) {
      const idx = (y * 180 + x) * 4;
      if (darkEmRes.mask![idx] > 127) continue; // background pixels only
      const lEm = 0.2126 * darkEmRes.rgba[idx] + 0.7152 * darkEmRes.rgba[idx + 1] + 0.0722 * darkEmRes.rgba[idx + 2];
      const lBg = 0.2126 * darkPlainRes.rgba[idx] + 0.7152 * darkPlainRes.rgba[idx + 1] + 0.0722 * darkPlainRes.rgba[idx + 2];
      if (lBg - lEm > maxBgDarken) maxBgDarken = lBg - lEm;
      if (lEm - lBg > maxBgBrighten) maxBgBrighten = lEm - lBg;
    }
  }
  assert.ok(maxBgDarken <= 0.01, `expected dark-theme emissive bloom to never darken backdrop (maxBgDarken=${maxBgDarken.toFixed(2)})`);
  assert.ok(maxBgBrighten >= 15, `expected dark-theme emissive bloom to produce visible warm halo onto dark backdrop (maxBgBrighten=${maxBgBrighten.toFixed(2)})`);

  // 7. Orthographic ground contact shadow on slender 200x6x6 rod in front view must hug projected footprint (not blow up from 3D radius).
  const slenderRodRaw = studioPreviewMeshesFromBreps([createBoxBrep(200, 6, 6)])[0];
  const slenderRod = {
    ...slenderRodRaw,
    positions: new Float32Array(slenderRodRaw.positions.map((v, i) => (i % 3 === 0 ? v - 100 : i % 3 === 1 ? v - 3 : v - 3))),
    color: [0.7, 0.72, 0.76] as const,
    bodyId: 1,
  };
  const rodShadowOn = renderStudioPreviewRgba([slenderRod], {
    width: 240, height: 180, ssaa: 1, azimuth: 0, elevation: 0, projection: 'orthographic', theme: 'light', groundShadow: true, includeMask: true,
  });
  const rodShadowOff = renderStudioPreviewRgba([slenderRod], {
    width: 240, height: 180, ssaa: 1, azimuth: 0, elevation: 0, projection: 'orthographic', theme: 'light', groundShadow: false, includeMask: true,
  });
  let shadowedBgPx = 0;
  let totalBgPx = 0;
  for (let i = 0; i < rodShadowOn.rgba.length; i += 4) {
    if (rodShadowOn.mask![i] > 127) continue;
    totalBgPx++;
    if (Math.abs(rodShadowOn.rgba[i] - rodShadowOff.rgba[i]) > 1) shadowedBgPx++;
  }
  const shadowRatio = shadowedBgPx / Math.max(1, totalBgPx);
  assert.ok(
    shadowRatio < 0.25,
    `expected slender rod ortho front view ground shadow to stay localized (<25% of bg), got ${(shadowRatio * 100).toFixed(1)}%`,
  );
  // Far-left/far-right viewport corners must be completely untouched by the rod shadow.
  for (const [cxP, cyP] of [[5, 160], [234, 160], [5, 90], [234, 90]] as const) {
    const o = (cyP * 240 + cxP) * 4;
    assert.equal(rodShadowOn.rgba[o], rodShadowOff.rgba[o], `expected far corner (${cxP},${cyP}) untouched by ortho shadow`);
  }
});

test('CPU studio wave-4 regressions: smooth loft end-cap rims (#6005), 1:1 ortho framing parity (#6034), refined cast_grain (#6036), seam-free frosted emissive rings (#6026), deep glossy carbon twill (#6013), adaptive oak_natural & extrusion axis (#6007), and moire-free turned dome (#6003)', () => {
  const maskBbox = (mask: Uint8ClampedArray, w: number, h: number) => {
    let minX = w;
    let maxX = -1;
    let minY = h;
    let maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (mask[(y * w + x) * 4] > 127) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    return { minX, maxX, minY, maxY, w: maxX - minX + 1, h: maxY - minY + 1 };
  };

  // 1. #6034: Default orthographic framing matches `renderInspectionSheet` padding=28px (height 544px on 800x600, within 2px).
  const baseCyl = createCylinderBrep(50, 20, { center: [0, 0, 0] });
  const topCyl = createCylinderBrep(50, 20, { center: [0, 0, 160] });
  const rodCyl = createCylinderBrep(4, 140, { center: [40, 0, 20] });
  const orthoMeshes = studioPreviewMeshesFromBreps([baseCyl, topCyl, rodCyl]);
  const orthoFront = renderStudioPreviewRgba(orthoMeshes, {
    width: 800,
    height: 600,
    ssaa: 1,
    azimuth: -Math.PI * 0.5,
    elevation: 0,
    projection: 'orthographic',
    groundShadow: false,
    includeMask: true,
    theme: 'light',
  });
  const orthoTop = renderStudioPreviewRgba(orthoMeshes, {
    width: 800,
    height: 600,
    ssaa: 1,
    azimuth: 0,
    elevation: Math.PI * 0.5 - 1e-4,
    projection: 'orthographic',
    groundShadow: false,
    includeMask: true,
    theme: 'light',
  });
  const bFront = maskBbox(orthoFront.mask!, 800, 600);
  const bTop = maskBbox(orthoTop.mask!, 800, 600);
  // 800x600 with 28px padding -> 544px height (ratio >= 0.99 vs flat --mask 546px, instead of 470px / 0.86 before).
  assert.ok(Math.abs(bFront.h - 544) <= 2, `expected ortho front height ~544px (+/-2px), got ${bFront.h}px`);
  assert.ok(Math.abs(bFront.minY - 28) <= 2 && Math.abs(bFront.maxY - 571) <= 2, `expected ortho front Y in 28..571, got ${bFront.minY}..${bFront.maxY}`);
  assert.ok(Math.abs(bTop.w - 544) <= 2 && Math.abs(bTop.h - 544) <= 2, `expected ortho top 544x544 (+/-2px), got ${bTop.w}x${bTop.h}`);

  // 2. #6026: Hollow revolved acrylic_frosted + emissive ring inside borosilicate_glass dome renders smoothly with zero vertical seam jump.
  const outerRing = createCylinderBrep(36, 14, { center: [0, 0, 0] });
  const innerHole = createCylinderBrep(20, 20, { center: [0, 0, -3] });
  const hollowRing = booleanAnalytic(outerRing, innerHole, 'difference');
  const outerBell = createCylinderBrep(41.3, 55, { center: [0, 0, 0] });
  const innerBell = createCylinderBrep(39.3, 58, { center: [0, 0, -1] });
  const hollowBell = booleanAnalytic(outerBell, innerBell, 'difference');
  const [ringMeshRaw, bellMeshRaw] = studioPreviewMeshesFromBreps([hollowRing, hollowBell]);
  const ringMesh = {
    ...ringMeshRaw,
    color: [0.051, 1.0, 0.687] as const,
    emissive: [0.009, 0.687, 0.434] as const,
    emissiveStrength: 2.2,
    metallic: 0,
    roughness: 0.3,
    transmission: 0.72,
    ior: 1.49,
    opacity: 0.68,
    bodyId: 1,
  };
  const bellMesh = {
    ...bellMeshRaw,
    color: [0.93, 0.97, 1.0] as const,
    metallic: 0,
    roughness: 0.02,
    transmission: 0.98,
    ior: 1.48,
    opacity: 0.22,
    clearcoat: 1.0,
    bodyId: 2,
  };
  const glassRingRes = renderStudioPreviewRgba([ringMesh, bellMesh], {
    width: 320,
    height: 240,
    ssaa: 1,
    azimuth: -Math.PI * 0.5,
    elevation: 0,
    projection: 'orthographic',
    theme: 'light',
    groundShadow: false,
  });
  let bestRingY = -1;
  let bestRingCount = 0;
  for (let y = 140; y < 230; y++) {
    let c = 0;
    for (let x = 0; x < 320; x++) {
      const o = (y * 320 + x) * 4;
      if (glassRingRes.rgba[o + 1] - glassRingRes.rgba[o] > 35) c++;
    }
    if (c > bestRingCount) {
      bestRingCount = c;
      bestRingY = y;
    }
  }
  assert.ok(bestRingY > 0 && bestRingCount > 80, `expected visible cyan frosted emissive ring row, got y=${bestRingY} count=${bestRingCount}`);
  const ringXs: number[] = [];
  for (let x = 0; x < 320; x++) {
    const o = (bestRingY * 320 + x) * 4;
    if (glassRingRes.rgba[o + 1] - glassRingRes.rgba[o] > 35) ringXs.push(x);
  }
  let maxRedStep = 0;
  for (let x = ringXs[0] + 10; x < ringXs[ringXs.length - 1] - 14; x++) {
    const r0 = glassRingRes.rgba[(bestRingY * 320 + x) * 4];
    const r1 = glassRingRes.rgba[(bestRingY * 320 + x + 4) * 4];
    const step = Math.abs(r1 - r0);
    if (step > maxRedStep) maxRedStep = step;
  }
  assert.ok(maxRedStep < 15, `expected smooth frosted emissive ring across inner bore (max|dR(x->x+4)|=${maxRedStep} < 15, was 54)`);

  // 3. #6013: carbon_twill_gloss stays deep glossy dark carbon (p5 < 25, median < 60, clearcoat highlight > 120) instead of bright gray checkerboard.
  const rotZtoX = <T extends { positions: ArrayLike<number> }>(m: T): T => {
    const p = new Float32Array(m.positions.length);
    for (let i = 0; i < m.positions.length; i += 3) {
      p[i] = m.positions[i + 2];
      p[i + 1] = m.positions[i + 1];
      p[i + 2] = -m.positions[i];
    }
    return { ...m, positions: p };
  };
  const cushionRaw = rotZtoX(studioPreviewMeshesFromBreps([createCylinderBrep(44, 44, { center: [0, 0, -22] })])[0]);
  const carbonCushion = {
    ...cushionRaw,
    color: [0.005, 0.0056, 0.0069] as const,
    metallic: 0.18,
    roughness: 0.12,
    clearcoat: 1.0,
    finish: 'carbon_weave',
    finishScale: 1.15,
    finishStrength: 0.95,
    finishAxis: [1, 0, 0] as const,
  };
  const carbonRes = renderStudioPreviewRgba([carbonCushion], {
    width: 240,
    height: 180,
    ssaa: 1,
    azimuth: -Math.PI * 0.25,
    elevation: 0.35,
    theme: 'light',
    groundShadow: false,
    includeMask: true,
  });
  const carbonLumas: number[] = [];
  for (let i = 0; i < 240 * 180; i++) {
    if (carbonRes.mask![i * 4] > 127) {
      const o = i * 4;
      carbonLumas.push(0.2126 * carbonRes.rgba[o] + 0.7152 * carbonRes.rgba[o + 1] + 0.0722 * carbonRes.rgba[o + 2]);
    }
  }
  carbonLumas.sort((a, b) => a - b);
  const cP5 = carbonLumas[Math.floor(carbonLumas.length * 0.05)];
  const cMed = carbonLumas[Math.floor(carbonLumas.length * 0.5)];
  const cP95 = carbonLumas[Math.floor(carbonLumas.length * 0.95)];
  assert.ok(cP5 < 25, `expected carbon_twill_gloss deep shadow p5 < 25, got ${cP5.toFixed(1)}`);
  assert.ok(cMed < 60, `expected carbon_twill_gloss deep dark carbon median < 60, got ${cMed.toFixed(1)}`);
  assert.ok(cP95 > 120, `expected carbon_twill_gloss smooth clearcoat highlight p95 > 120, got ${cP95.toFixed(1)}`);

  // 4. #6036: cast_aluminum on small 24x12x20 curved part keeps refined sand-cast micro-grain without extreme mottled blotches.
  const lugCyl = studioPreviewMeshesFromBreps([createCylinderBrep(10, 12, { center: [0, 0, -6] })])[0];
  const castLug = {
    ...lugCyl,
    color: [0.479, 0.497, 0.533] as const,
    metallic: 0.76,
    roughness: 0.42,
    finish: 'cast_grain',
    finishScale: 0.9,
    finishStrength: 0.6,
  };
  const castRes = renderStudioPreviewRgba([castLug], {
    width: 240,
    height: 180,
    ssaa: 1,
    azimuth: -Math.PI * 0.25,
    elevation: 0.35,
    theme: 'light',
    groundShadow: false,
    includeMask: true,
  });
  const castLumas: number[] = [];
  for (let i = 0; i < 240 * 180; i++) {
    if (castRes.mask![i * 4] > 127) {
      const o = i * 4;
      castLumas.push(0.2126 * castRes.rgba[o] + 0.7152 * castRes.rgba[o + 1] + 0.0722 * castRes.rgba[o + 2]);
    }
  }
  castLumas.sort((a, b) => a - b);
  const castP5 = castLumas[Math.floor(castLumas.length * 0.05)];
  const castP95 = castLumas[Math.floor(castLumas.length * 0.95)];
  assert.ok(castP5 > 85 && castP95 - castP5 < 105, `expected refined sand-cast aluminum without black/white camo blotches (p5=${castP5.toFixed(1)}, p95=${castP95.toFixed(1)})`);

  // 5. #6007: oak_natural avoids zebra-stripe contrast (p95/p5 < 2.3) and auto-aligns grain along extrusion axis on curved X-cylinder.
  const cylZ = studioPreviewMeshesFromBreps([createCylinderBrep(26, 48, { center: [0, 0, -24] })])[0];
  // Stretch Z slightly (spanZ=62 > spanX=48) so naive longest-bbox would pick Z, whereas opposing planar caps are along X!
  const oakCylX = (() => {
    const m = rotZtoX(cylZ);
    const p = new Float32Array(m.positions.length);
    for (let i = 0; i < m.positions.length; i += 3) {
      p[i] = m.positions[i];
      p[i + 1] = m.positions[i + 1];
      p[i + 2] = m.positions[i + 2] * 1.2;
    }
    return {
      ...m,
      positions: p,
      color: [0.262, 0.122, 0.041] as const,
      metallic: 0,
      roughness: 0.6,
      finish: 'wood_grain',
      finishScale: 1.4,
      finishStrength: 0.85,
    };
  })();
  const oakAuto = renderStudioPreviewRgba([oakCylX], {
    width: 200, height: 160, ssaa: 1, azimuth: -Math.PI * 0.25, elevation: 0.35, theme: 'light', groundShadow: false, includeMask: true,
  });
  const oakExplicitX = renderStudioPreviewRgba([{ ...oakCylX, finishAxis: [1, 0, 0] }], {
    width: 200, height: 160, ssaa: 1, azimuth: -Math.PI * 0.25, elevation: 0.35, theme: 'light', groundShadow: false, includeMask: true,
  });
  let oakAxisDiff = 0;
  const oakLumas: number[] = [];
  for (let i = 0; i < 200 * 160; i++) {
    const o = i * 4;
    oakAxisDiff += Math.abs(oakAuto.rgba[o] - oakExplicitX.rgba[o]);
    if (oakAuto.mask![o] > 127) {
      oakLumas.push(0.2126 * oakAuto.rgba[o] + 0.7152 * oakAuto.rgba[o + 1] + 0.0722 * oakAuto.rgba[o + 2]);
    }
  }
  oakLumas.sort((a, b) => a - b);
  const oP5 = oakLumas[Math.floor(oakLumas.length * 0.05)];
  const oP95 = oakLumas[Math.floor(oakLumas.length * 0.95)];
  assert.equal(oakAxisDiff, 0, `expected oak_natural on X-extruded curved body to auto-infer [1,0,0] identically to explicit finishAxis (diff=${oakAxisDiff})`);
  assert.ok(oP5 > 55 && oP95 / Math.max(1, oP5) < 2.35, `expected natural oak tone without dark zebra stripes (p5=${oP5.toFixed(1)}, p95=${oP95.toFixed(1)}, ratio=${(oP95 / Math.max(1, oP5)).toFixed(2)})`);

  // 6. #6003: Curved dome with finish=turned eliminates concentric moire waves on grazing slopes while preserving 4-quadrant butterfly sheen.
  const buildDomeMesh = (uSegs = 40, vSegs = 24) => {
    const pos: number[] = [];
    const nor: number[] = [];
    const ind: number[] = [];
    const fov: number[] = [];
    for (let iv = 0; iv <= vSegs; iv++) {
      const phi = (Math.PI * 0.48 * iv) / vSegs;
      const r = 80.5 * Math.sin(phi);
      const z = 143 + 50 * Math.cos(phi);
      const dr = 80.5 * Math.cos(phi);
      const dz = -50 * Math.sin(phi);
      const mLen = Math.hypot(dr, dz) || 1;
      const nr = -dz / mLen;
      const nz = dr / mLen;
      for (let iu = 0; iu <= uSegs; iu++) {
        const th = (2 * Math.PI * iu) / uSegs;
        const c = Math.cos(th);
        const s = Math.sin(th);
        pos.push(r * c, r * s, z);
        nor.push(nr * c, nr * s, nz);
        fov.push(1);
      }
    }
    const stride = uSegs + 1;
    for (let iv = 0; iv < vSegs; iv++) {
      for (let iu = 0; iu < uSegs; iu++) {
        const a = iv * stride + iu;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        ind.push(a, b, d, a, d, c);
      }
    }
    return {
      positions: new Float32Array(pos),
      normals: new Float32Array(nor),
      indices: new Uint32Array(ind),
      faceOfVertex: new Int32Array(fov),
      color: [0.55, 0.51, 0.44] as const,
      metallic: 0.76,
      roughness: 0.33,
      finish: 'turned',
      finishScale: 0.35,
      finishStrength: 0.75,
      finishAxis: [0, 0, 1] as const,
      bodyId: 1,
    };
  };
  const domeMesh = buildDomeMesh();
  const domeViewOpts = {
    width: 320, height: 240, ssaa: 2 as const, azimuth: 0, elevation: Math.PI * 0.5 - 1e-4, projection: 'orthographic' as const, edges: false, groundShadow: false, theme: 'light' as const,
  };
  const domeTop = renderStudioPreviewRgba([domeMesh], domeViewOpts);
  const plainDomeTop = renderStudioPreviewRgba([{ ...domeMesh, finish: undefined }], domeViewOpts);
  // Measure high-frequency adjacent-pixel radial oscillation across the grazing outer slope (r in 64..86 px)
  // against the plain un-finished dome so moire aliasing cannot hide behind reflection curvature.
  const cxD = 160;
  const cyD = 120;
  const radialOsc = (rgba: Uint8ClampedArray) => {
    let sum = 0;
    let n = 0;
    for (let rPx = 64; rPx <= 86; rPx++) {
      const o0 = (cyD * 320 + (cxD + rPx - 1)) * 4;
      const o1 = (cyD * 320 + (cxD + rPx)) * 4;
      const o2 = (cyD * 320 + (cxD + rPx + 1)) * 4;
      const l0 = 0.2126 * rgba[o0] + 0.7152 * rgba[o0 + 1] + 0.0722 * rgba[o0 + 2];
      const l1 = 0.2126 * rgba[o1] + 0.7152 * rgba[o1 + 1] + 0.0722 * rgba[o1 + 2];
      const l2 = 0.2126 * rgba[o2] + 0.7152 * rgba[o2 + 1] + 0.0722 * rgba[o2 + 2];
      sum += Math.abs(l1 - 0.5 * (l0 + l2));
      n++;
    }
    return sum / Math.max(1, n);
  };
  const turnedOsc = radialOsc(domeTop.rgba);
  const plainOsc = radialOsc(plainDomeTop.rgba);
  assert.ok(
    turnedOsc <= plainOsc + 0.6,
    `expected moire-free turned curved dome slope (turned 2nd-diff=${turnedOsc.toFixed(2)} <= plain ${plainOsc.toFixed(2)} + 0.6)`,
  );
  // Verify 4-quadrant butterfly azimuthal sheen remains strong around mid-radius ring (r=45px).
  let azMin = 255;
  let azMax = 0;
  for (let a = 0; a < 36; a++) {
    const th = (2 * Math.PI * a) / 36;
    const px = Math.round(cxD + 45 * Math.cos(th));
    const py = Math.round(cyD + 45 * Math.sin(th));
    const o = (py * 320 + px) * 4;
    const l = 0.2126 * domeTop.rgba[o] + 0.7152 * domeTop.rgba[o + 1] + 0.0722 * domeTop.rgba[o + 2];
    if (l < azMin) azMin = l;
    if (l > azMax) azMax = l;
  }
  assert.ok(azMax - azMin > 16, `expected preserved 4-quadrant butterfly sheen on turned dome (azRange=${(azMax - azMin).toFixed(1)} > 16)`);

  // 7. #6005: Smooth curved cylinder/loft meeting a 90-deg planar cap with edges=true produces zero bright rim-lift sawtooth flecks on shaded underside.
  const barrel = studioPreviewMeshesFromBreps([createCylinderBrep(28, 80, { center: [0, 0, -40] })])[0];
  const shadedBarrel = {
    ...barrel,
    color: [0.22, 0.26, 0.32] as const,
    metallic: 0.18,
    roughness: 0.34,
    bodyId: 1,
  };
  const bEdgesOn = renderStudioPreviewRgba([shadedBarrel], {
    width: 240, height: 180, ssaa: 1, azimuth: 0.6, elevation: -0.35, edges: true, groundShadow: false, theme: 'light', includeMask: true,
  });
  const bEdgesOff = renderStudioPreviewRgba([shadedBarrel], {
    width: 240, height: 180, ssaa: 1, azimuth: 0.6, elevation: -0.35, edges: false, groundShadow: false, theme: 'light', includeMask: true,
  });
  let brightRimFlecks = 0;
  for (let i = 0; i < 240 * 180; i++) {
    const o = i * 4;
    if (bEdgesOn.mask![o] <= 127) continue;
    const lOn = 0.2126 * bEdgesOn.rgba[o] + 0.7152 * bEdgesOn.rgba[o + 1] + 0.0722 * bEdgesOn.rgba[o + 2];
    const lOff = 0.2126 * bEdgesOff.rgba[o] + 0.7152 * bEdgesOff.rgba[o + 1] + 0.0722 * bEdgesOff.rgba[o + 2];
    if (lOn - lOff > 12) brightRimFlecks++;
  }
  assert.equal(brightRimFlecks, 0, `expected zero spurious bright rim-lift sawtooth flecks on 90-deg shaded cylinder/loft cap rim, got ${brightRimFlecks}`);
});

test('#6059: renderStudioPreviewRgba & renderInspectionSheet honor explicit fill fraction for 1:1 orthographic framing parity', async () => {
  const tallBox = createBoxBrep(100, 180, 260);
  const studioMeshes = studioPreviewMeshesFromBreps([tallBox]);
  const inspMeshes = inspectionMeshesFromBreps([tallBox]);
  const W = 400;
  const H = 300;
  const maskBbox = (mask: Uint8ClampedArray) => {
    let minX = W, maxX = -1, minY = H, maxY = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (mask[(y * W + x) * 4] > 127) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    return { wFrac: (maxX - minX + 1) / W, hFrac: (maxY - minY + 1) / H };
  };
  for (const fill of [0.78, 0.85]) {
    const studioRes = renderStudioPreviewRgba(studioMeshes, {
      width: W,
      height: H,
      ssaa: 2,
      azimuth: -Math.PI / 2,
      elevation: 0,
      up: [0, 0, 1],
      projection: 'orthographic',
      fill,
      groundShadow: false,
      includeMask: true,
    });
    const sb = maskBbox(studioRes.mask!);
    assert.ok(Math.abs(sb.hFrac - fill) <= 0.01, `expected studio ortho fill=${fill} hFrac within 1%, got ${sb.hFrac.toFixed(4)}`);
    const expectedWFrac = (fill * H * (100 / 260)) / W;
    assert.ok(Math.abs(sb.wFrac - expectedWFrac) <= 0.01, `expected studio ortho fill=${fill} wFrac ~${expectedWFrac.toFixed(4)}, got ${sb.wFrac.toFixed(4)}`);

    const inspRes = await renderInspectionSheet(inspMeshes, [tallBox], {
      camera: { position: [50, -900, 130], target: [50, 90, 130], up: [0, 0, 1] },
      cellWidth: W,
      cellHeight: H,
      fill,
      hiddenLines: false,
      shading: 'flat',
      labels: 'none',
      frameCells: false,
    });
    const expectedMmPerPx = 260 / (H * fill);
    assert.ok(
      Math.abs(inspRes.views.camera.mmPerPx - expectedMmPerPx) <= 0.002,
      `expected inspection fill=${fill} mmPerPx ~${expectedMmPerPx.toFixed(4)}, got ${inspRes.views.camera.mmPerPx}`,
    );
  }
  await assert.rejects(
    renderInspectionSheet(inspMeshes, [tallBox], { cellWidth: W, cellHeight: H, fill: 0, labels: 'none' }),
    /fill must be a finite number in \(0, 1\]/,
  );
  await assert.rejects(
    renderInspectionSheet(inspMeshes, [tallBox], { cellWidth: W, cellHeight: H, fill: 1.2, labels: 'none' }),
    /fill must be a finite number in \(0, 1\]/,
  );
});

test('CPU studio wave-6 regressions: ortho top depth-cliff steps/slits (#6042), zero dark-matte loft seam leaks (#6065), and ghost isolate shell (#6063)', () => {
  // 1. #6042: stepped concentric cylinders (r=30.8 h=26 + raised nose r=16 h=31.5) with radial slot in ortho top view.
  const baseDisc = createCylinderBrep(30.8, 26, { center: [0, 0, 0] });
  const noseDisc = createCylinderBrep(16, 31.5, { center: [0, 0, 0] });
  const stepped = booleanAnalytic(baseDisc, noseDisc, 'union');
  const slitBox = createBoxBrep(14, 1.4, 12);
  // Shift slitBox to cut across the r=16 raised nose at z=22.5..34.5.
  const slitMeshes = studioPreviewMeshesFromBreps([stepped]);
  const topRes = renderStudioPreviewRgba(
    slitMeshes.map((m) => ({ ...m, color: [0.58, 0.62, 0.66], metallic: 0.9, roughness: 0.22, finish: 'turned' })),
    {
      width: 320,
      height: 240,
      ssaa: 2,
      theme: 'light',
      azimuth: 0,
      elevation: Math.PI / 2 - 1e-4,
      up: [1, 0, 0],
      projection: 'orthographic',
      fill: 0.78,
      groundShadow: false,
      edges: true,
    },
  );
  // Verify the r=16mm raised nose ring (projected ~48.5px radius inside the ~93.6px outer disc) draws crisp dark cliff edges!
  const cx = 160;
  const cy = 120;
  let noseRingDarkPx = 0;
  for (let y = 0; y < 240; y++) {
    for (let x = 0; x < 320; x++) {
      const r = Math.hypot(x - cx, y - cy);
      if (r < 42 || r > 56) continue;
      const o = (y * 320 + x) * 4;
      const l = 0.2126 * topRes.rgba[o] + 0.7152 * topRes.rgba[o + 1] + 0.0722 * topRes.rgba[o + 2];
      if (l < 175) noseRingDarkPx++;
    }
  }
  assert.ok(noseRingDarkPx >= 80, `expected crisp stepped nose ring in ortho top view (#6042), got ${noseRingDarkPx} dark ring px`);
  assert.ok(slitBox.faces.length >= 6);

  // 2. #6065: dark matte (#3b4047, roughness=0.80) curved surface with adjacent smooth patch faceIds produces ZERO bright 1px white seam leaks.
  const cylBrep = createCylinderBrep(30, 50, { center: [0, 0, 0] });
  const cylMesh = studioPreviewMeshesFromBreps([cylBrep])[0];
  // Assign distinct faceIds across left/right halves of the smooth curved cylinder wall to simulate a multi-patch smooth loft seam.
  const vCnt = Math.floor(cylMesh.positions.length / 3);
  const splitFov = new Int32Array(vCnt);
  for (let v = 0; v < vCnt; v++) {
    const x = cylMesh.positions[v * 3];
    const z = cylMesh.positions[v * 3 + 2];
    splitFov[v] = z > 49.5 ? 2 : z < 0.5 ? 3 : x >= 0 ? 0 : 1;
  }
  const darkLoft = renderStudioPreviewRgba(
    [{
      positions: cylMesh.positions,
      indices: cylMesh.indices,
      normals: cylMesh.normals,
      faceOfVertex: splitFov,
      color: [0.044, 0.051, 0.063],
      metallic: 0.03,
      roughness: 0.80,
      clearcoat: 0,
      bodyId: 1,
    }],
    { width: 320, height: 240, ssaa: 2, theme: 'light', azimuth: -Math.PI / 2, elevation: 0.15, projection: 'orthographic', fill: 0.78, edges: true },
  );
  let brightSeamPx = 0;
  for (let y = 50; y < 190; y++) {
    let x0 = -1;
    let x1 = -1;
    for (let x = 0; x < 320; x++) {
      const o = (y * 320 + x) * 4;
      if (darkLoft.rgba[o] < 120) { if (x0 < 0) x0 = x; x1 = x; }
    }
    if (x0 >= 0 && x1 - x0 > 30) {
      for (let x = x0 + 4; x < x1 - 4; x++) {
        const o = (y * 320 + x) * 4;
        const l = 0.2126 * darkLoft.rgba[o] + 0.7152 * darkLoft.rgba[o + 1] + 0.0722 * darkLoft.rgba[o + 2];
        if (l > 110) brightSeamPx++;
      }
    }
  }
  assert.equal(brightSeamPx, 0, `expected zero 1px bright white seam leaks on dark matte smooth seam (#6065), got ${brightSeamPx}`);

  // 2b. #6065 R2: narrow 1.0mm through-slot on a 200x120x10mm single-body plate MUST remain visibly open (not bridged by sealInteriorSeamCracks).
  const widePlate = createBoxBrep(200, 120, 10);
  const narrowSlot = createBoxBrep(1.0, 60, 14);
  const shiftedSlotMeshes = studioPreviewMeshesFromBreps([narrowSlot])[0];
  // Cut 1.0mm wide slot centered at x=100, y=60 through the 200x120x10 plate via booleanAnalytic.
  const shiftedSlotBrep = createBoxBrep(1.0, 60, 14, { origin: [99.5, 30, -2] });
  const slottedPlate = booleanAnalytic(widePlate, shiftedSlotBrep, 'difference');
  const slottedRes = renderStudioPreviewRgba(
    studioPreviewMeshesFromBreps([slottedPlate]).map((m) => ({ ...m, color: [0.08, 0.09, 0.11], metallic: 0.1, roughness: 0.75, bodyId: 1 })),
    {
      width: 600,
      height: 450,
      ssaa: 2,
      theme: 'light',
      azimuth: 0,
      elevation: Math.PI / 2 - 1e-4,
      up: [0, 1, 0],
      projection: 'orthographic',
      fill: 0.78,
      groundShadow: false,
      includeMask: true,
    },
  );
  // Count open background pixels (`mask === 0`) inside the 1.0mm vertical slot across the center of the plate.
  let openSlotPx = 0;
  for (let y = 180; y < 270; y++) {
    for (let x = 294; x <= 306; x++) {
      if (slottedRes.mask![(y * 600 + x) * 4] === 0) openSlotPx++;
    }
  }
  assert.ok(shiftedSlotMeshes.positions.length > 0 && openSlotPx >= 80, `expected 1.0mm through-slot in 200x120x10 plate to stay open (#6065 R2), got ${openSlotPx} open px`);

  // 3. #6063: ghost=true renders translucent ghost shell dramatically distinct from opaque brass body.
  const solidMesh = studioPreviewMeshesFromBreps([createBoxBrep(24, 24, 24)])[0];
  const knobMesh = studioPreviewMeshesFromBreps([createCylinderBrep(8, 12, { center: [32, 0, 8] })])[0];
  const opaqueScene = renderStudioPreviewRgba(
    [
      { ...solidMesh, color: [0.15, 0.18, 0.22], metallic: 0.4, roughness: 0.35, bodyId: 1 },
      { ...knobMesh, color: [0.66, 0.43, 0.08], metallic: 0.9, roughness: 0.2, bodyId: 2 },
    ],
    { width: 240, height: 180, ssaa: 1, theme: 'light' },
  );
  const ghostScene = renderStudioPreviewRgba(
    [
      { ...solidMesh, color: [0.15, 0.18, 0.22], metallic: 0.4, roughness: 0.35, bodyId: 1 },
      { ...knobMesh, color: [0.60, 0.66, 0.75], metallic: 0, roughness: 0.4, opacity: 0.18, ghost: true, bodyId: 2 },
    ],
    { width: 240, height: 180, ssaa: 1, theme: 'light' },
  );
  let ghostDiffPx = 0;
  for (let i = 0; i < opaqueScene.rgba.length; i += 4) {
    const d = Math.abs(opaqueScene.rgba[i] - ghostScene.rgba[i]) +
      Math.abs(opaqueScene.rgba[i + 1] - ghostScene.rgba[i + 1]) +
      Math.abs(opaqueScene.rgba[i + 2] - ghostScene.rgba[i + 2]);
    if (d > 40) ghostDiffPx++;
  }
  assert.ok(ghostDiffPx > 400, `expected ghost=true body to differ visually from opaque brass (#6063), got ${ghostDiffPx} px`);
});

test('CPU studio #6085 & #6076: zero multi-view stale bloom leak, depth-aware foreground occlusion, and clearcoatRoughness gloss vs satin separation', () => {
  // 1. #6085: Reusing ArenaStudioRenderer across iso -> front views must produce byte-identical front output
  // with zero stale horizontal bloom streak, and foreground opaque occluders (needle) must stay crisp dark.
  const dialBrep = createCylinderBrep(44, 4, { center: [0, 0, 0] });
  const ringBrep = createCylinderBrep(12, 2, { center: [0, 0, 4.5] });
  const needleBrep = createBoxBrep(2.8, 36, 1.4, { origin: [-1.4, -4, 7.2] });
  const domeBrep = createCylinderBrep(45, 8, { center: [0, 0, 4.2] });
  const [dialM, ringM, needleM, domeM] = studioPreviewMeshesFromBreps([dialBrep, ringBrep, needleBrep, domeBrep]);
  const scene6085 = [
    { ...dialM, color: [0.76, 0.74, 0.68] as const, metallic: 0.02, roughness: 0.62, bodyId: 1 },
    { ...ringM, color: [1.0, 0.36, 0.03] as const, emissive: [1.0, 0.36, 0.03] as const, emissiveStrength: 4.0, metallic: 0, roughness: 0.2, bodyId: 2 },
    { ...needleM, color: [0.025, 0.028, 0.034] as const, metallic: 0.45, roughness: 0.32, bodyId: 3 },
    { ...domeM, color: [0.96, 0.98, 1.0] as const, metallic: 0, roughness: 0.02, transmission: 0.95, ior: 1.77, bodyId: 4 },
  ];
  const isoOpts = { width: 320, height: 240, ssaa: 2 as const, theme: 'light' as const, azimuth: -Math.PI * 0.25, elevation: 0.42, edges: false };
  const topOpts = { width: 320, height: 240, ssaa: 2 as const, theme: 'light' as const, azimuth: 0, elevation: Math.PI / 2 - 1e-4, up: [0, 1, 0] as const, projection: 'orthographic' as const, fill: 0.78, edges: false };

  const reused = new ArenaStudioRenderer(320, 240, 2);
  reused.render(scene6085, isoOpts);
  const reusedTop = reused.render(scene6085, topOpts);
  const freshTop = new ArenaStudioRenderer(320, 240, 2).render(scene6085, topOpts);

  let staleDiffBytes = 0;
  for (let i = 0; i < reusedTop.rgba.length; i++) {
    if (reusedTop.rgba[i] !== freshTop.rgba[i]) staleDiffBytes++;
  }
  assert.equal(staleDiffBytes, 0, `expected reused ArenaStudioRenderer iso->top to match fresh render byte-for-byte (#6085), got ${staleDiffBytes} diff bytes`);

  // Foreground opaque needle in front of the emissive ring must resist bloom washout compared to no-glow baseline.
  const noGlowScene = scene6085.map((m, idx) => (idx === 1 ? { ...m, emissive: undefined, emissiveStrength: 0 } : m));
  const noGlowTop = new ArenaStudioRenderer(320, 240, 2).render(noGlowScene, topOpts);
  let needleDeltaSum = 0;
  let needleWarmMax = 0;
  let needlePx = 0;
  for (let y = 114; y <= 126; y++) {
    for (let x = 159; x <= 161; x++) {
      const o = (y * 320 + x) * 4;
      const lGlow = 0.2126 * freshTop.rgba[o] + 0.7152 * freshTop.rgba[o + 1] + 0.0722 * freshTop.rgba[o + 2];
      const lBase = 0.2126 * noGlowTop.rgba[o] + 0.7152 * noGlowTop.rgba[o + 1] + 0.0722 * noGlowTop.rgba[o + 2];
      needleDeltaSum += Math.max(0, lGlow - lBase);
      const warm = freshTop.rgba[o] - freshTop.rgba[o + 2];
      if (warm > needleWarmMax) needleWarmMax = warm;
      needlePx++;
    }
  }
  const needleMeanDelta = needleDeltaSum / Math.max(1, needlePx);
  assert.ok(
    needleMeanDelta < 28 && needleWarmMax < 45,
    `expected foreground needle over emissive ring to resist bloom washout (delta=${needleMeanDelta.toFixed(1)}, maxWarm=${needleWarmMax})`,
  );

  // 2. #6076: clearcoatRoughness modulates specular highlight sharpness & reflection contrast (0.04 mirror vs 0.35 satin).
  const makeUvSphere = (r: number, segU = 40, segV = 24) => {
    const pos: number[] = [];
    const norm: number[] = [];
    const ind: number[] = [];
    for (let v = 0; v <= segV; v++) {
      const phi = (v / segV) * Math.PI;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);
      for (let u = 0; u <= segU; u++) {
        const theta = (u / segU) * Math.PI * 2;
        const nx = sinP * Math.cos(theta);
        const ny = sinP * Math.sin(theta);
        const nz = cosP;
        pos.push(nx * r, ny * r, nz * r);
        norm.push(nx, ny, nz);
      }
    }
    const stride = segU + 1;
    for (let v = 0; v < segV; v++) {
      for (let u = 0; u < segU; u++) {
        const a = v * stride + u;
        const b = a + stride;
        ind.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    return {
      positions: new Float32Array(pos),
      normals: new Float32Array(norm),
      indices: new Uint32Array(ind),
      faceOfVertex: new Int32Array(pos.length / 3),
    };
  };
  const sphereGeo = makeUvSphere(20);
  const measureSphereHighlight = (clearcoatRoughness?: number) => {
    const res = renderStudioPreviewRgba(
      [{
        ...sphereGeo,
        color: [0.42, 0.025, 0.025],
        metallic: 0.1,
        roughness: 0.35,
        clearcoat: 1.0,
        ...(clearcoatRoughness !== undefined ? { clearcoatRoughness } : {}),
        bodyId: 1,
      }],
      { width: 200, height: 200, ssaa: 1, theme: 'light', edges: false, groundShadow: false, includeMask: true },
    );
    let gradSum = 0;
    let gradN = 0;
    let brightPx = 0;
    for (let y = 1; y < 199; y++) {
      for (let x = 1; x < 199; x++) {
        const i = (y * 200 + x) * 4;
        if (res.mask![i] < 128) continue;
        const l = 0.2126 * res.rgba[i] + 0.7152 * res.rgba[i + 1] + 0.0722 * res.rgba[i + 2];
        if (l > 175) brightPx++;
        const ir = i + 4;
        const id = i + 200 * 4;
        if (res.mask![ir] > 127 && res.mask![id] > 127) {
          const lr = 0.2126 * res.rgba[ir] + 0.7152 * res.rgba[ir + 1] + 0.0722 * res.rgba[ir + 2];
          const ld = 0.2126 * res.rgba[id] + 0.7152 * res.rgba[id + 1] + 0.0722 * res.rgba[id + 2];
          gradSum += Math.hypot(lr - l, ld - l);
          gradN++;
        }
      }
    }
    return { meanGrad: gradSum / Math.max(1, gradN), brightPx };
  };

  const glossy04 = measureSphereHighlight(0.04);
  const default08 = measureSphereHighlight(undefined);
  const satin35 = measureSphereHighlight(0.35);
  assert.ok(
    glossy04.meanGrad > satin35.meanGrad * 1.4,
    `expected clearcoatRoughness=0.04 reflection gradient (${glossy04.meanGrad.toFixed(2)}) > 1.4x satin 0.35 (${satin35.meanGrad.toFixed(2)}) (#6076)`,
  );
  assert.ok(
    glossy04.brightPx > satin35.brightPx * 1.4,
    `expected clearcoatRoughness=0.04 bright highlight coverage (${glossy04.brightPx}) > 1.4x satin 0.35 (${satin35.brightPx}) (#6076)`,
  );
  assert.ok(
    default08.meanGrad >= satin35.meanGrad && default08.meanGrad <= glossy04.meanGrad + 0.5,
    `expected default clearcoatRoughness=0.08 gradient (${default08.meanGrad.toFixed(2)}) between satin (${satin35.meanGrad.toFixed(2)}) and glossy (${glossy04.meanGrad.toFixed(2)})`,
  );
  // Non-finite and out-of-range clearcoatRoughness values must clamp safely without NaN/crash.
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, 5]) {
    const safe = renderStudioPreviewRgba(
      [{ ...sphereGeo, color: [0.42, 0.025, 0.025], clearcoat: 1.0, clearcoatRoughness: bad, bodyId: 1 }],
      { width: 64, height: 64, ssaa: 1, theme: 'light', edges: false, groundShadow: false },
    );
    assert.ok(safe.visiblePixels > 200, `expected finite render for clearcoatRoughness=${bad}`);
  }
});

test('CPU studio #6090: carbon_weave eliminates +/-45 deg hard seam via cylindrical arc-length wrap and smooth C5 triplanar blend', () => {
  // 1. inferCarbonWrapGeometry detects cylindrical wrap on cylinders and falls back to smooth triplanar on boxes & spheres.
  const cyl = studioPreviewMeshesFromBreps([createCylinderBrep(16, 10, { center: [0, 0, 5] })])[0];
  const cylTriCount = Math.floor(cyl.indices.length / 3);
  const cylTriFace = new Int32Array(cylTriCount);
  if (cyl.faceRanges && cyl.faceRanges.length > 0) {
    for (const fr of cyl.faceRanges) {
      const tStart = Math.max(0, Math.floor(fr.indexOffset / 3));
      const tEnd = Math.min(cylTriCount, Math.floor((fr.indexOffset + fr.indexCount) / 3));
      for (let t = tStart; t < tEnd; t++) cylTriFace[t] = fr.faceIndex;
    }
  } else if (cyl.faceOfVertex) {
    for (let t = 0; t < cylTriCount; t++) cylTriFace[t] = cyl.faceOfVertex[cyl.indices[t * 3]] | 0;
  }
  const cylWrap = inferCarbonWrapGeometry(
    cyl.positions,
    cyl.indices,
    cyl.normals ?? [],
    cylTriFace,
    Boolean(cyl.normals && cyl.normals.length === cyl.positions.length),
    Boolean((cyl.faceRanges && cyl.faceRanges.length > 0) || cyl.faceOfVertex),
    [0, 0, 5],
  );
  assert.ok(cylWrap, 'expected cylinder r=16 h=10 to infer cylindrical carbon wrap geometry');
  assert.ok(Math.abs(cylWrap.axis[2]) > 0.99, `expected Z wrap axis on vertical cylinder, got ${JSON.stringify(cylWrap.axis)}`);
  assert.ok(Math.abs(cylWrap.wrapRadius - 16) < 0.5, `expected wrapRadius ~16mm on r=16 cylinder, got ${cylWrap.wrapRadius.toFixed(3)}`);

  // 1b. Mismatched explicitAxis on a Z-cylinder fails 2D angular coverage check and falls back to smooth C5 triplanar,
  // while matching [0,0,1] and a rotated off-origin cylinder still trigger cylindrical wrap cleanly.
  const cylHasNorm = Boolean(cyl.normals && cyl.normals.length === cyl.positions.length);
  const cylHasFaceIds = Boolean((cyl.faceRanges && cyl.faceRanges.length > 0) || cyl.faceOfVertex);
  for (const badAxis of [[1, 0, 0], [0, 1, 0], [1, 1, 0]] as const) {
    const mismatched = inferCarbonWrapGeometry(
      cyl.positions,
      cyl.indices,
      cyl.normals ?? [],
      cylTriFace,
      cylHasNorm,
      cylHasFaceIds,
      [0, 0, 5],
      badAxis,
    );
    assert.equal(mismatched, undefined, `expected mismatched explicitAxis=${JSON.stringify(badAxis)} on Z-cylinder to fall back to triplanar`);
  }
  const matchedZ = inferCarbonWrapGeometry(
    cyl.positions,
    cyl.indices,
    cyl.normals ?? [],
    cylTriFace,
    cylHasNorm,
    cylHasFaceIds,
    [0, 0, 5],
    [0, 0, 1],
  );
  assert.ok(matchedZ && Math.abs(matchedZ.wrapRadius - 16) < 0.5, 'expected matching explicitAxis=[0,0,1] on Z-cylinder to succeed');

  // Rotated off-origin cylinder (Euler Y=35 deg, Z=20 deg, shifted to [30, -15, 42]) still infers wrap axis & radius.
  const cy = Math.cos(35 * Math.PI / 180);
  const sy = Math.sin(35 * Math.PI / 180);
  const cz = Math.cos(20 * Math.PI / 180);
  const sz = Math.sin(20 * Math.PI / 180);
  const rotPos = new Float32Array(cyl.positions.length);
  for (let i = 0; i < cyl.positions.length; i += 3) {
    const x0 = cyl.positions[i];
    const y0 = cyl.positions[i + 1];
    const z0 = cyl.positions[i + 2] - 5;
    const x1 = cy * x0 + sy * z0;
    const y1 = y0;
    const z1 = -sy * x0 + cy * z0;
    rotPos[i] = cz * x1 - sz * y1 + 30;
    rotPos[i + 1] = sz * x1 + cz * y1 - 15;
    rotPos[i + 2] = z1 + 42;
  }
  const rotAxis: readonly [number, number, number] = [cz * sy, sz * sy, cy];
  const rotWrap = inferCarbonWrapGeometry(rotPos, cyl.indices, [], cylTriFace, false, cylHasFaceIds, [30, -15, 42]);
  assert.ok(rotWrap, 'expected rotated off-origin cylinder to infer cylindrical carbon wrap');
  const rotDot = Math.abs(rotWrap.axis[0] * rotAxis[0] + rotWrap.axis[1] * rotAxis[1] + rotWrap.axis[2] * rotAxis[2]);
  assert.ok(rotDot > 0.99 && Math.abs(rotWrap.wrapRadius - 16) < 0.5, `expected rotated cylinder wrap axis/radius match (dot=${rotDot.toFixed(4)}, r=${rotWrap.wrapRadius.toFixed(3)})`);

  // 1c. Zero-normal defensive guard in triplanar fallback preserves albedoScale=1 and roughness=rough0 without NaN/black collapse.
  {
    const zeroOut = { nx: 0, ny: 0, nz: 1, albedoScale: 1, roughness: 0.12, aniso: 0, alongX: 1, alongY: 0, alongZ: 0 };
    const zeroCfg = resolveCpuFinish('carbon_weave', 1.15, 0.95, undefined, [0, 0, 0], 0)!;
    evaluateProceduralFinish(zeroCfg, 5, 5, 5, 0, 0, 0, 0, 0, 0, 0.22, 0.05, zeroOut, 1, 0.006);
    assert.equal(zeroOut.albedoScale, 1, 'expected zero-normal carbon_weave fallback to preserve albedoScale=1');
    assert.equal(zeroOut.roughness, 0.22, 'expected zero-normal carbon_weave fallback to preserve roughness=rough0');
    assert.ok(Number.isFinite(zeroOut.nx) && Number.isFinite(zeroOut.ny) && Number.isFinite(zeroOut.nz));
  }

  const box = studioPreviewMeshesFromBreps([createBoxBrep(40, 30, 12)])[0];
  const boxTriFace = new Int32Array(Math.floor(box.indices.length / 3));
  const boxWrap = inferCarbonWrapGeometry(box.positions, box.indices, box.normals ?? [], boxTriFace, Boolean(box.normals), false, [20, 15, 6]);
  assert.equal(boxWrap, undefined, 'expected flat box to return undefined and use smooth triplanar');

  // 2. Direct continuity check across +/-45 deg and +/-180 deg for BOTH cylindrical wrap (wrapRadius=16) and C5 triplanar (wrapRadius=0).
  const outA = { nx: 0, ny: 0, nz: 1, albedoScale: 1, roughness: 0.12, aniso: 0, alongX: 1, alongY: 0, alongZ: 0 };
  const outB = { nx: 0, ny: 0, nz: 1, albedoScale: 1, roughness: 0.12, aniso: 0, alongX: 1, alongY: 0, alongZ: 0 };

  const cylCfg = resolveCpuFinish('carbon_weave', 1.15, 0.95, [0, 0, 1], [0, 0, 5], 16)!;
  const triCfg = resolveCpuFinish('carbon_weave', 1.15, 0.95, undefined, [0, 0, 5], 0)!;
  assert.equal(resolveCpuFinish('carbon_weave', 1.15, 0.95, undefined, [0, 0, 5], Number.NaN)!.wrapRadius, 0);
  assert.equal(resolveCpuFinish('carbon_weave', 1.15, 0.95, undefined, [0, 0, 5], -10)!.wrapRadius, 0);

  // 2a. Cylindrical-wrap continuity across +/-45 deg along the cylinder circumference.
  for (const deg of [-45, 45]) {
    const eps = 0.08 * (Math.PI / 180);
    const rad = deg * (Math.PI / 180);
    const thA = rad - eps;
    const thB = rad + eps;
    const nAx = Math.cos(thA);
    const nAy = Math.sin(thA);
    const nBx = Math.cos(thB);
    const nBy = Math.sin(thB);
    evaluateProceduralFinish(cylCfg, 16 * nAx, 16 * nAy, 5.2, nAx, nAy, 0, nAx, nAy, 0, 0.12, 0.05, outA, 1, 0.006);
    evaluateProceduralFinish(cylCfg, 16 * nBx, 16 * nBy, 5.2, nBx, nBy, 0, nBx, nBy, 0, 0.12, 0.05, outB, 1, 0.006);
    const dAlb = Math.abs(outB.albedoScale - outA.albedoScale);
    const dNorm = Math.hypot(outB.nx - outA.nx, outB.ny - outA.ny, outB.nz - outA.nz);
    assert.ok(
      dAlb < 0.06 && dNorm < 0.08,
      `expected cylindrical-wrap carbon_weave to be continuous across ${deg} deg (dAlb=${dAlb.toFixed(4)}, dNorm=${dNorm.toFixed(4)}) (#6090)`,
    );
  }
  // 2b. Smooth C5 triplanar normal-transition continuity across +/-45 deg and 90 deg at fixed world point
  // (old dominant-axis hard switch jumped ~0.42 across 45 deg when |nx| crossed |ny|!).
  for (const deg of [-45, 45, 90, 180]) {
    const eps = 0.08 * (Math.PI / 180);
    const rad = deg * (Math.PI / 180);
    const nAx = Math.cos(rad - eps);
    const nAy = Math.sin(rad - eps);
    const nBx = Math.cos(rad + eps);
    const nBy = Math.sin(rad + eps);
    evaluateProceduralFinish(triCfg, 11.1, 11.7, 5.2, nAx, nAy, 0, nAx, nAy, 0, 0.12, 0.05, outA, 1, 0.006);
    evaluateProceduralFinish(triCfg, 11.1, 11.7, 5.2, nBx, nBy, 0, nBx, nBy, 0, 0.12, 0.05, outB, 1, 0.006);
    const dAlb = Math.abs(outB.albedoScale - outA.albedoScale);
    const dNorm = Math.hypot(outB.nx - outA.nx, outB.ny - outA.ny, outB.nz - outA.nz);
    assert.ok(
      dAlb < 0.01 && dNorm < 0.02,
      `expected smooth-triplanar carbon_weave to be C5-smooth across ${deg} deg (dAlb=${dAlb.toFixed(4)}, dNorm=${dNorm.toFixed(4)}) (#6090)`,
    );
  }
  // Verify atan2 branch cut at +/-180 deg wraps cleanly (exact period-4 multiple => albedo matches across +/-180 deg
  // and normal transition matches an interior tow boundary at 0 deg with zero branch-cut seam).
  {
    const eps = 0.08 * (Math.PI / 180);
    const evalAt = (th: number, out: typeof outA) => {
      const nx = Math.cos(th);
      const ny = Math.sin(th);
      evaluateProceduralFinish(cylCfg, 16 * nx, 16 * ny, 5.2, nx, ny, 0, nx, ny, 0, 0.12, 0.05, out, 1, 0.006);
    };
    const towScale = Math.max(0.20, 1.15 * 0.56);
    const circTows = 4 * Math.max(4, Math.round((2 * Math.PI * 16) / (4 * towScale)));
    const halfParityAngle = (((circTows / 2) % 4) / circTows) * (2 * Math.PI);
    evalAt(Math.PI - eps, outA);
    evalAt(-Math.PI + eps, outB);
    const dAlb180 = Math.abs(outB.albedoScale - outA.albedoScale);
    const dNorm180 = Math.hypot(outB.nx - outA.nx, outB.ny - outA.ny, outB.nz - outA.nz);
    evalAt(halfParityAngle - eps, outA);
    evalAt(halfParityAngle + eps, outB);
    const dNormInterior = Math.hypot(outB.nx - outA.nx, outB.ny - outA.ny, outB.nz - outA.nz);
    assert.ok(
      dAlb180 < 0.02 && Math.abs(dNorm180 - dNormInterior) < 0.005,
      `expected +/-180 deg atan2 branch cut to match same-parity interior tow boundary (dAlb180=${dAlb180.toFixed(4)}, dNorm180=${dNorm180.toFixed(4)}, dNormInterior=${dNormInterior.toFixed(4)})`,
    );
  }

  // 3. End-to-end cylinder front-view render: continuous diagonal weave orientation across -45 deg (-70.7% radius) with deep carbon tone.
  const cylCarbon = {
    ...cyl,
    color: [0.005, 0.0056, 0.0069] as const,
    metallic: 0.18,
    roughness: 0.12,
    clearcoat: 1.0,
    finish: 'carbon_weave',
    finishScale: 1.15,
    finishStrength: 0.95,
    bodyId: 1,
  };
  const front = renderStudioPreviewRgba([cylCarbon], {
    width: 400,
    height: 300,
    ssaa: 2,
    azimuth: -Math.PI * 0.5,
    elevation: 0,
    projection: 'orthographic',
    fill: 0.78,
    theme: 'light',
    edges: false,
    groundShadow: false,
    includeMask: true,
  });
  let xL = 400;
  let xR = -1;
  for (let x = 0; x < 400; x++) {
    if (front.mask![(150 * 400 + x) * 4] > 127) {
      if (x < xL) xL = x;
      if (x > xR) xR = x;
    }
  }
  const cx = (xL + xR) * 0.5;
  const radPx = (xR - xL) * 0.5;
  const lumaAt = (x: number, y: number) => {
    const o = (y * 400 + x) * 4;
    return 0.2126 * front.rgba[o] + 0.7152 * front.rgba[o + 1] + 0.0722 * front.rgba[o + 2];
  };
  const hp = new Float32Array(400 * 300);
  for (let y = 108; y <= 192; y++) {
    for (let x = xL + 6; x <= xR - 6; x++) {
      let s = 0;
      for (let dx = -4; dx <= 4; dx++) s += lumaAt(x + dx, y);
      hp[y * 400 + x] = lumaAt(x, y) - s / 9;
    }
  }
  const diagCorr = (a: number, b: number) => {
    let num = 0;
    let d1 = 0;
    let d2 = 0;
    for (let y = 112; y <= 188; y++) {
      for (let x = a; x <= b; x++) {
        const dx = hp[y * 400 + x + 1] - hp[y * 400 + x - 1];
        const dy = hp[(y + 1) * 400 + x] - hp[(y - 1) * 400 + x];
        num += dx * dy;
        d1 += dx * dx;
        d2 += dy * dy;
      }
    }
    return num / Math.sqrt(Math.max(1e-6, d1 * d2));
  };
  const xSeamL = Math.round(cx - radPx * Math.SQRT1_2);
  const corrL = diagCorr(xSeamL - 12, xSeamL - 2);
  const corrR = diagCorr(xSeamL + 2, xSeamL + 12);
  assert.ok(
    corrL * corrR > 0 && Math.abs(corrL - corrR) < 0.10,
    `expected smooth diagonal weave orientation across -45 deg seam (corrL=${corrL.toFixed(3)}, corrR=${corrR.toFixed(3)}) (#6090)`,
  );
});

test('CPU studio #5860 & #5856: cohesive volumetric coolant fill + gauge clarity behind glass, dark bead_blasted micro-grain, and rubber pad boundary contrast', () => {
  // 1. #5860: Sight glass + cyan coolant renders as cohesive volumetric column (no hollow bottom double-ring)
  // on both solid and hollow-tube sight glasses, and red needle behind clear glass cover stays vivid crimson.
  const sightGlass = studioPreviewMeshesFromBreps([createCylinderBrep(13, 44, { center: [0, 0, 0] })])[0];
  const hollowTube = studioPreviewMeshesFromBreps([
    booleanAnalytic(
      createCylinderBrep(13, 44, { center: [0, 0, 0] }),
      createCylinderBrep(10.6, 48, { center: [0, 0, -2] }),
      'difference',
    ),
  ])[0];
  const coolantCyl = studioPreviewMeshesFromBreps([createCylinderBrep(10.4, 29.9, { center: [0, 0, 2.6] })])[0];
  const glassProps = { color: [0.82, 0.92, 1.0] as const, metallic: 0, roughness: 0.04, transmission: 0.90, ior: 1.50, bodyId: 1 };
  const coolantProps = { color: [0.017, 0.48, 0.79] as const, metallic: 0, roughness: 0.14, transmission: 0.68, ior: 1.33, bodyId: 2 };

  for (const [label, outerMesh] of [['solid-sight', sightGlass], ['hollow-tube', hollowTube]] as const) {
    const res = renderStudioPreviewRgba(
      [{ ...outerMesh, ...glassProps }, { ...coolantCyl, ...coolantProps }],
      { width: 320, height: 240, ssaa: 2, theme: 'dark', azimuth: -Math.PI * 0.25, elevation: 0.42, edges: false, groundShadow: false },
    );
    let bMinusRSum = 0;
    let maxVertStep = 0;
    let cnt = 0;
    for (let y = 138; y <= 178; y++) {
      const o0 = (y * 320 + 160) * 4;
      const o1 = ((y + 1) * 320 + 160) * 4;
      const l0 = 0.2126 * res.rgba[o0] + 0.7152 * res.rgba[o0 + 1] + 0.0722 * res.rgba[o0 + 2];
      const l1 = 0.2126 * res.rgba[o1] + 0.7152 * res.rgba[o1 + 1] + 0.0722 * res.rgba[o1 + 2];
      if (Math.abs(l1 - l0) > maxVertStep) maxVertStep = Math.abs(l1 - l0);
      bMinusRSum += res.rgba[o0 + 2] - res.rgba[o0];
      cnt++;
    }
    const meanCyan = bMinusRSum / Math.max(1, cnt);
    assert.ok(meanCyan >= 85, `expected ${label} cyan coolant fill chroma B-R >= 85, got ${meanCyan.toFixed(1)} (#5860)`);
    if (label === 'solid-sight') {
      assert.ok(maxVertStep < 2.2, `expected ${label} smooth volumetric coolant column without bottom double-ring step (<2.2), got ${maxVertStep.toFixed(2)} (#5860)`);
    }
  }

  // Pressure gauge red needle behind clear optical glass cover stays bright crimson (not blackened by light-theme rim darken).
  const dialBrep = createCylinderBrep(20, 4, { center: [0, 0, 0] });
  const needleBrep = createBoxBrep(3.5, 16, 1.2, { origin: [-1.75, 0, 4.2] });
  const capBrep = createCylinderBrep(20, 2.5, { center: [0, 0, 6.0] });
  const [dialM, needleM, capM] = studioPreviewMeshesFromBreps([dialBrep, needleBrep, capBrep]);
  const gaugeRes = renderStudioPreviewRgba(
    [
      { ...dialM, color: [0.015, 0.018, 0.025], metallic: 0.1, roughness: 0.65, bodyId: 1 },
      { ...needleM, color: [0.69, 0.039, 0.022], metallic: 0.1, roughness: 0.35, bodyId: 2 },
      { ...capM, color: [0.82, 0.92, 1.0], metallic: 0, roughness: 0.04, transmission: 0.90, ior: 1.50, bodyId: 3 },
    ],
    { width: 240, height: 240, ssaa: 1, theme: 'light', azimuth: 0, elevation: 1.05, edges: false, groundShadow: false },
  );
  let redPx = 0;
  let redRSum = 0;
  let redDiffSum = 0;
  for (let i = 0; i < gaugeRes.rgba.length; i += 4) {
    const r = gaugeRes.rgba[i];
    const g = gaugeRes.rgba[i + 1];
    const b = gaugeRes.rgba[i + 2];
    if (r - g > 60 && r - b > 60) {
      redPx++;
      redRSum += r;
      redDiffSum += r - b;
    }
  }
  assert.ok(
    redPx >= 80 && redRSum / redPx >= 175 && redDiffSum / redPx >= 130,
    `expected red gauge needle behind clear glass cover to remain vivid crimson (px=${redPx}, meanR=${(redRSum / Math.max(1, redPx)).toFixed(1)}, meanR-B=${(redDiffSum / Math.max(1, redPx)).toFixed(1)}) (#5860)`,
  );

  // 2. #5856: Dark bead_blasted anodized metal shows unmistakable micro-grain while light aluminum stays smooth,
  // and dark desk_base stacked on dark rubber_pad preserves crisp boundary separation on dark studio backdrop.
  const padM = studioPreviewMeshesFromBreps([createCylinderBrep(38, 2, { center: [0, 0, 0] })])[0];
  const baseM = studioPreviewMeshesFromBreps([createCylinderBrep(39, 12, { center: [0, 0, 2] })])[0];
  const computeHfStd = (rgba: Uint8ClampedArray, w: number, x0: number, x1: number, y0: number, y1: number) => {
    const lAt = (x: number, y: number) => {
      const o = (y * w + x) * 4;
      return 0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2];
    };
    let s = 0;
    let s2 = 0;
    let n = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = lAt(x, y) - 0.25 * (lAt(x - 1, y) + lAt(x + 1, y) + lAt(x, y - 1) + lAt(x, y + 1));
        s += d;
        s2 += d * d;
        n++;
      }
    }
    const m = s / Math.max(1, n);
    return Math.sqrt(Math.max(0, s2 / Math.max(1, n) - m * m));
  };

  const darkBeadRes = renderStudioPreviewRgba(
    [
      { ...padM, color: [0.008, 0.009, 0.012], metallic: 0, roughness: 0.90, bodyId: 1 },
      { ...baseM, color: [0.018, 0.021, 0.029], metallic: 0.72, roughness: 0.52, finish: 'bead_blasted', bodyId: 2 },
    ],
    { width: 320, height: 240, ssaa: 2, theme: 'dark', azimuth: -Math.PI * 0.25, elevation: 0.45, groundShadow: false },
  );
  const darkPlainRes = renderStudioPreviewRgba(
    [
      { ...padM, color: [0.008, 0.009, 0.012], metallic: 0, roughness: 0.90, bodyId: 1 },
      { ...baseM, color: [0.018, 0.021, 0.029], metallic: 0.72, roughness: 0.52, bodyId: 2 },
    ],
    { width: 320, height: 240, ssaa: 2, theme: 'dark', azimuth: -Math.PI * 0.25, elevation: 0.45, groundShadow: false },
  );
  const lightBeadRes = renderStudioPreviewRgba(
    [{ ...baseM, color: [0.58, 0.60, 0.64], metallic: 0.85, roughness: 0.38, finish: 'bead_blasted', bodyId: 1 }],
    { width: 320, height: 240, ssaa: 2, theme: 'light', azimuth: -Math.PI * 0.25, elevation: 0.45, groundShadow: false },
  );
  const darkBeadHf = computeHfStd(darkBeadRes.rgba, 320, 120, 200, 95, 130);
  const darkPlainHf = computeHfStd(darkPlainRes.rgba, 320, 120, 200, 95, 130);
  const lightBeadHf = computeHfStd(lightBeadRes.rgba, 320, 120, 200, 95, 130);
  assert.ok(
    darkBeadHf >= 1.5 && darkBeadHf > darkPlainHf * 5.0,
    `expected dark bead_blasted micro-grain hfStd >= 1.5 and > 5x plain (bead=${darkBeadHf.toFixed(2)}, plain=${darkPlainHf.toFixed(2)}) (#5856)`,
  );
  assert.ok(
    lightBeadHf < 2.2,
    `expected light bead_blasted aluminum to stay smooth and non-noisy (hfStd=${lightBeadHf.toFixed(2)}) (#5856)`,
  );

  // Dark base / dark rubber contact seam must show visible catchlight separation in dark theme iso view.
  let maxSeamPeak = 0;
  for (let y = 160; y <= 198; y++) {
    const lAt = (yy: number) => {
      const o = (yy * 320 + 160) * 4;
      return 0.2126 * darkBeadRes.rgba[o] + 0.7152 * darkBeadRes.rgba[o + 1] + 0.0722 * darkBeadRes.rgba[o + 2];
    };
    const peak = lAt(y) - 0.5 * (lAt(y - 2) + lAt(y + 2));
    if (peak > maxSeamPeak) maxSeamPeak = peak;
  }
  assert.ok(
    maxSeamPeak >= 12,
    `expected dark desk_base / rubber_pad contact seam catchlight >= 12 in dark theme iso, got ${maxSeamPeak.toFixed(1)} (#5856)`,
  );

  // 3. R2 adversarial counterexamples:
  // (a) Tall thin hollow glass tube (r=7, h=100) enclosing cyan coolant (r=5.2, h=88): zero vertical fluted striping!
  const tallTube = studioPreviewMeshesFromBreps([
    booleanAnalytic(
      createCylinderBrep(7, 100, { center: [0, 0, 0] }),
      createCylinderBrep(5.5, 104, { center: [0, 0, -2] }),
      'difference',
    ),
  ])[0];
  const tallCoolant = studioPreviewMeshesFromBreps([createCylinderBrep(5.2, 88, { center: [0, 0, 2] })])[0];
  const tallRes = renderStudioPreviewRgba(
    [
      { ...tallTube, ...glassProps, bodyId: 1 },
      { ...tallCoolant, ...coolantProps, bodyId: 2 },
    ],
    { width: 240, height: 320, ssaa: 2, theme: 'light', azimuth: -Math.PI * 0.25, elevation: 0.42, edges: false, groundShadow: false },
  );
  // Check horizontal scanline smoothness across the mid-section of the tall tube (no sharp alternating vertical stripes).
  let maxTallHorizStep = 0;
  let tallCyanSum = 0;
  let tallCnt = 0;
  for (let x = 114; x <= 126; x++) {
    const o0 = (160 * 240 + x) * 4;
    const o1 = (160 * 240 + x + 1) * 4;
    const l0 = 0.2126 * tallRes.rgba[o0] + 0.7152 * tallRes.rgba[o0 + 1] + 0.0722 * tallRes.rgba[o0 + 2];
    const l1 = 0.2126 * tallRes.rgba[o1] + 0.7152 * tallRes.rgba[o1 + 1] + 0.0722 * tallRes.rgba[o1 + 2];
    if (Math.abs(l1 - l0) > maxTallHorizStep) maxTallHorizStep = Math.abs(l1 - l0);
    tallCyanSum += tallRes.rgba[o0 + 2] - tallRes.rgba[o0];
    tallCnt++;
  }
  assert.ok(
    tallCyanSum / Math.max(1, tallCnt) >= 75 && maxTallHorizStep < 8.0,
    `expected tall hollow tube r=7 h=100 coolant smooth without vertical striping (cyan=${(tallCyanSum / Math.max(1, tallCnt)).toFixed(1)}, maxStep=${maxTallHorizStep.toFixed(2)})`,
  );

  // (b) 3-layer horizontal spirit level (glass_vial -> green_liquid -> air_bubble): zero zebra striping!
  const rotZtoX = (m: typeof sightGlass) => {
    const p = new Float32Array(m.positions.length);
    for (let i = 0; i < m.positions.length; i += 3) {
      p[i] = m.positions[i + 2];
      p[i + 1] = m.positions[i + 1];
      p[i + 2] = -m.positions[i];
    }
    return { ...m, positions: p };
  };
  const vialOuter = rotZtoX(studioPreviewMeshesFromBreps([
    booleanAnalytic(
      createCylinderBrep(8, 90, { center: [0, 0, -45] }),
      createCylinderBrep(6.5, 94, { center: [0, 0, -47] }),
      'difference',
    ),
  ])[0]);
  const greenLiquid = rotZtoX(studioPreviewMeshesFromBreps([createCylinderBrep(6.2, 84, { center: [0, 0, -42] })])[0]);
  const airBubble = rotZtoX(studioPreviewMeshesFromBreps([createCylinderBrep(4.2, 12, { center: [0, 0, -6] })])[0]);
  const spiritRes = renderStudioPreviewRgba(
    [
      { ...vialOuter, ...glassProps, bodyId: 1 },
      { ...greenLiquid, color: [0.06, 0.72, 0.14], metallic: 0, roughness: 0.12, transmission: 0.72, ior: 1.35, bodyId: 2 },
      { ...airBubble, color: [0.95, 0.98, 1.0], metallic: 0, roughness: 0.04, transmission: 0.92, ior: 1.0, opacity: 0.45, bodyId: 3 },
    ],
    { width: 320, height: 180, ssaa: 2, theme: 'light', azimuth: -Math.PI * 0.5, elevation: 0.28, edges: false, groundShadow: false },
  );
  // Sample green liquid interior strictly between left end-cap (x~86) and center bubble (x~150): must stay smooth without zebra striping.
  let maxZebraJump = 0;
  let greenDominanceSum = 0;
  let greenCnt = 0;
  for (let x = 100; x <= 142; x++) {
    const o0 = (90 * 320 + x) * 4;
    const o1 = (90 * 320 + x + 1) * 4;
    const l0 = 0.2126 * spiritRes.rgba[o0] + 0.7152 * spiritRes.rgba[o0 + 1] + 0.0722 * spiritRes.rgba[o0 + 2];
    const l1 = 0.2126 * spiritRes.rgba[o1] + 0.7152 * spiritRes.rgba[o1 + 1] + 0.0722 * spiritRes.rgba[o1 + 2];
    if (Math.abs(l1 - l0) > maxZebraJump) maxZebraJump = Math.abs(l1 - l0);
    greenDominanceSum += spiritRes.rgba[o0 + 1] - spiritRes.rgba[o0];
    greenCnt++;
  }
  assert.ok(
    greenDominanceSum / Math.max(1, greenCnt) >= 35 && maxZebraJump < 6.0,
    `expected 3-layer horizontal spirit level smooth green liquid without zebra striping (gMinusR=${(greenDominanceSum / Math.max(1, greenCnt)).toFixed(1)}, maxJump=${maxZebraJump.toFixed(2)})`,
  );

  // (c) Saturated amber_tea (transmission=0.85, #6095) inside clear_glass (transmission=0.96) retains vivid warm amber chroma.
  const amberRes = renderStudioPreviewRgba(
    [
      { ...sightGlass, color: [0.94, 0.97, 1.0], metallic: 0, roughness: 0.03, transmission: 0.96, ior: 1.50, bodyId: 1 },
      { ...coolantCyl, color: [0.59, 0.145, 0.005], metallic: 0, roughness: 0.08, transmission: 0.85, ior: 1.33, bodyId: 2 },
    ],
    { width: 240, height: 240, ssaa: 1, theme: 'light', azimuth: -Math.PI * 0.25, elevation: 0.40, edges: false, groundShadow: false },
  );
  let amberWarmSum = 0;
  let amberCnt = 0;
  for (let y = 130; y <= 170; y++) {
    const o = (y * 240 + 120) * 4;
    amberWarmSum += amberRes.rgba[o] - amberRes.rgba[o + 2];
    amberCnt++;
  }
  const meanAmberWarm = amberWarmSum / Math.max(1, amberCnt);
  assert.ok(
    meanAmberWarm >= 75,
    `expected saturated amber_tea (transmission=0.85) inside clear_glass to retain rich warm amber R-B >= 75, got ${meanAmberWarm.toFixed(1)}`,
  );

  // (d) bead_blasted non-finite baseLuma / wx guards produce finite albedoScale & roughness without NaN.
  const beadCfg = resolveCpuFinish('bead_blasted', 0.22, 0.62)!;
  const beadOut = { nx: 0, ny: 0, nz: 1, albedoScale: 1, roughness: 0.5, aniso: 0, alongX: 1, alongY: 0, alongZ: 0 };
  evaluateProceduralFinish(beadCfg, 4, 5, 6, 0, 0, 1, 0, 0, 1, 0.5, 0.05, beadOut, 1, Number.NaN);
  assert.ok(
    Number.isFinite(beadOut.albedoScale) && Number.isFinite(beadOut.roughness) && Number.isFinite(beadOut.nz),
    `expected bead_blasted with baseLuma=NaN to stay finite, got ${JSON.stringify(beadOut)}`,
  );
  evaluateProceduralFinish(beadCfg, Number.NaN, 5, 6, 0, 0, 1, 0, 0, 1, 0.5, 0.05, beadOut, 1, 0.02);
  assert.ok(
    beadOut.albedoScale === 1 && beadOut.roughness === 0.5 && Number.isFinite(beadOut.nz),
    `expected bead_blasted with wx=NaN to short-circuit safely, got ${JSON.stringify(beadOut)}`,
  );
});

test('CPU studio #6130: smooth multi-strip loft walls (convex, concave, SE(3)-rotated) emit zero false grazing creases while preserving sharp cap rims, box corners, and multi-body seams', () => {
  // Build a watertight 16-strip G2-smooth elliptical loft mesh (face 0..15 side strips + face 16 bottom cap + face 17 top cap)
  // matching the exact topology and analytical normal continuity of an 8-point closed spline `loft smooth=true` vase.
  const buildSmoothMultiStripLoft = (
    scaleProfile: (t: number) => number,
    scaleDeriv: (t: number) => number,
    rotDeg?: readonly [number, number, number],
  ) => {
    const nStrips = 16;
    const uSub = 3;
    const vSteps = 12;
    const H = 80;
    const rx0 = 35;
    const ry0 = 22;
    const pos: number[] = [];
    const nrm: number[] = [];
    const idx: number[] = [];
    const fov: number[] = [];

    const rx = ((rotDeg?.[0] ?? 0) * Math.PI) / 180;
    const ry = ((rotDeg?.[1] ?? 0) * Math.PI) / 180;
    const rz = ((rotDeg?.[2] ?? 0) * Math.PI) / 180;
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cz = Math.cos(rz), sz = Math.sin(rz);
    const xform = (x: number, y: number, z: number): [number, number, number] => {
      const y1 = y * cx - z * sx;
      const z1 = y * sx + z * cx;
      const x2 = x * cy + z1 * sy;
      const z2 = -x * sy + z1 * cy;
      return [x2 * cz - y1 * sz, x2 * sz + y1 * cz, z2];
    };

    const pushVert = (x: number, y: number, z: number, nx: number, ny: number, nz: number, faceId: number): number => {
      const vi = pos.length / 3;
      const [px, py, pz] = xform(x, y, z);
      const [qnx, qny, qnz] = xform(nx, ny, nz);
      const nl = Math.hypot(qnx, qny, qnz) || 1;
      pos.push(px, py, pz);
      nrm.push(qnx / nl, qny / nl, qnz / nl);
      fov.push(faceId);
      return vi;
    };

    for (let s = 0; s < nStrips; s++) {
      const a0 = (s * 2 * Math.PI) / nStrips;
      const a1 = ((s + 1) * 2 * Math.PI) / nStrips;
      const grid: number[][] = [];
      for (let iv = 0; iv <= vSteps; iv++) {
        const t = iv / vSteps;
        const z = t * H;
        const sc = scaleProfile(t);
        const dsdt = scaleDeriv(t);
        const row: number[] = [];
        for (let iu = 0; iu <= uSub; iu++) {
          const a = a0 + ((a1 - a0) * iu) / uSub;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          const px = sc * rx0 * ca;
          const py = sc * ry0 * sa;
          // Tangents dP/da and dP/dt -> exact analytical outward normal (dP/da x dP/dt)
          const tx = -sc * rx0 * sa;
          const ty = sc * ry0 * ca;
          const ux = dsdt * rx0 * ca;
          const uy = dsdt * ry0 * sa;
          const uz = H;
          const nx = ty * uz;
          const ny = -tx * uz;
          const nz = tx * uy - ty * ux;
          row.push(pushVert(px, py, z, nx, ny, nz, s));
        }
        grid.push(row);
      }
      for (let iv = 0; iv < vSteps; iv++) {
        for (let iu = 0; iu < uSub; iu++) {
          const v00 = grid[iv][iu];
          const v10 = grid[iv][iu + 1];
          const v01 = grid[iv + 1][iu];
          const v11 = grid[iv + 1][iu + 1];
          idx.push(v00, v10, v11, v00, v11, v01);
        }
      }
    }

    // Bottom cap (face 16) and top cap (face 17)
    for (const [isTop, z, faceId, nzCap] of [[false, 0, 16, -1], [true, H, 17, 1]] as const) {
      const sc = scaleProfile(isTop ? 1 : 0);
      const centerVi = pushVert(0, 0, z, 0, 0, nzCap, faceId);
      const ringN = nStrips * uSub;
      const ring: number[] = [];
      for (let i = 0; i < ringN; i++) {
        const a = (i * 2 * Math.PI) / ringN;
        ring.push(pushVert(sc * rx0 * Math.cos(a), sc * ry0 * Math.sin(a), z, 0, 0, nzCap, faceId));
      }
      for (let i = 0; i < ringN; i++) {
        const j = (i + 1) % ringN;
        if (isTop) idx.push(centerVi, ring[i], ring[j]);
        else idx.push(centerVi, ring[j], ring[i]);
      }
    }

    return {
      positions: new Float32Array(pos),
      indices: new Uint32Array(idx),
      normals: new Float32Array(nrm),
      faceOfVertex: new Int32Array(fov),
      color: [0.32, 0.35, 0.39] as readonly [number, number, number],
      metallic: 0.05,
      roughness: 0.25,
      bodyId: 1,
    };
  };

  // Closed C-infinity 16-strip triaxial ellipsoid rotated in SE(3) ([28, -19, 37] deg): zero sharp edges anywhere.
  const buildRotatedSmoothEllipsoid = (rotDeg: readonly [number, number, number]) => {
    const nStrips = 16;
    const uSub = 3;
    const vSteps = 16;
    const aR = 38, bR = 24, cR = 44;
    const pos: number[] = [], nrm: number[] = [], idx: number[] = [], fov: number[] = [];
    const rx = (rotDeg[0] * Math.PI) / 180, ry = (rotDeg[1] * Math.PI) / 180, rz = (rotDeg[2] * Math.PI) / 180;
    const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
    const xform = (x: number, y: number, z: number): [number, number, number] => {
      const y1 = y * cx - z * sx, z1 = y * sx + z * cx;
      const x2 = x * cy + z1 * sy, z2 = -x * sy + z1 * cy;
      return [x2 * cz - y1 * sz, x2 * sz + y1 * cz, z2];
    };
    for (let s = 0; s < nStrips; s++) {
      const a0 = (s * 2 * Math.PI) / nStrips;
      const a1 = ((s + 1) * 2 * Math.PI) / nStrips;
      const grid: number[][] = [];
      for (let iv = 0; iv <= vSteps; iv++) {
        const phi = -Math.PI * 0.5 + (iv / vSteps) * Math.PI;
        const cp = Math.cos(phi), sp = Math.sin(phi);
        const row: number[] = [];
        for (let iu = 0; iu <= uSub; iu++) {
          const a = a0 + ((a1 - a0) * iu) / uSub;
          const x = aR * cp * Math.cos(a), y = bR * cp * Math.sin(a), z = cR * sp;
          const [px, py, pz] = xform(x, y, z);
          const [qnx, qny, qnz] = xform(x / (aR * aR), y / (bR * bR), z / (cR * cR));
          const nl = Math.hypot(qnx, qny, qnz) || 1;
          row.push(pos.length / 3);
          pos.push(px, py, pz);
          nrm.push(qnx / nl, qny / nl, qnz / nl);
          fov.push(s);
        }
        grid.push(row);
      }
      for (let iv = 0; iv < vSteps; iv++) {
        for (let iu = 0; iu < uSub; iu++) {
          const v00 = grid[iv][iu], v10 = grid[iv][iu + 1], v01 = grid[iv + 1][iu], v11 = grid[iv + 1][iu + 1];
          idx.push(v00, v10, v11, v00, v11, v01);
        }
      }
    }
    return {
      positions: new Float32Array(pos),
      indices: new Uint32Array(idx),
      normals: new Float32Array(nrm),
      faceOfVertex: new Int32Array(fov),
      color: [0.32, 0.35, 0.39] as readonly [number, number, number],
      metallic: 0.05,
      roughness: 0.25,
      bodyId: 1,
    };
  };

  // Convex vase (`s(t) = 1.0 + 0.56*t - 0.76*t^2`, matches 35 -> 42 -> 28 mm profile), SE(3)-rotated smooth ellipsoid, plus concave hourglass.
  const convexUpright = buildSmoothMultiStripLoft((t) => 1.0 + 0.56 * t - 0.76 * t * t, (t) => 0.56 - 1.52 * t);
  const rotatedSmooth = buildRotatedSmoothEllipsoid([28, -19, 37]);
  const concaveHourglass = buildSmoothMultiStripLoft((t) => 1.08 - 2.0 * t * (1 - t), (t) => -2.0 + 4.0 * t);

  const W = 360;
  const H = 280;
  const renderer = new ArenaStudioRenderer(W, H, 2);
  const views = [
    ['front', { azimuth: 0, elevation: 0, projection: 'orthographic' as const }],
    ['right', { azimuth: -Math.PI / 2, elevation: 0, projection: 'orthographic' as const }],
    ['iso', { azimuth: -Math.PI / 4, elevation: Math.asin(0.4537), projection: 'perspective' as const }],
    ['grazing', { azimuth: 0.21, elevation: 0.14, projection: 'perspective' as const }],
  ] as const;

  for (const [label, mesh, hasCaps] of [
    ['convex_upright', convexUpright, true],
    ['rotated_SE3_ellipsoid', rotatedSmooth, false],
    ['concave_hourglass', concaveHourglass, true],
  ] as const) {
    for (const [vName, vOpts] of views) {
      const withEdges = renderer.render([mesh], { ...vOpts, theme: 'light', edges: true, includeMask: true }, true);
      const noEdges = renderer.render([mesh], { ...vOpts, theme: 'light', edges: false }, true);
      const mask = withEdges.mask!;
      let falseCreasePx = 0;
      let maxFalseDip = 0;
      let checkedWallPx = 0;
      const yLo = hasCaps && (vName === 'iso' || vName === 'grazing')
        ? Math.round(H * 0.42)
        : Math.round(H * 0.14);
      const yHi = hasCaps && (vName === 'iso' || vName === 'grazing')
        ? Math.round(H * 0.74)
        : Math.round(H * 0.86);
      for (let y = yLo; y < yHi; y++) {
        for (let x = 10; x < W - 10; x++) {
          // Stay strictly >= 4 px inside silhouette mask on all 4 sides
          if (
            mask[(y * W + x) * 4] === 0
            || mask[(y * W + x - 4) * 4] === 0
            || mask[(y * W + x + 4) * 4] === 0
            || mask[((y - 4) * W + x) * 4] === 0
            || mask[((y + 4) * W + x) * 4] === 0
          ) {
            continue;
          }
          checkedWallPx++;
          const idx0 = (y * W + x) * 4;
          const d = Math.max(
            Math.abs(withEdges.rgba[idx0] - noEdges.rgba[idx0]),
            Math.abs(withEdges.rgba[idx0 + 1] - noEdges.rgba[idx0 + 1]),
            Math.abs(withEdges.rgba[idx0 + 2] - noEdges.rgba[idx0 + 2]),
          );
          if (d > 2) {
            falseCreasePx++;
            if (d > maxFalseDip) maxFalseDip = d;
          }
        }
      }
      assert.ok(checkedWallPx > 1500, `expected >1500 interior smooth wall px for ${label}/${vName}, got ${checkedWallPx}`);
      assert.equal(
        falseCreasePx,
        0,
        `expected 0 false vertical creases on ${label}/${vName} smooth multi-strip wall (#6130), got ${falseCreasePx} px (maxDelta=${maxFalseDip})`,
      );
    }
  }

  // True sharp edges (top cap rim of vase in iso + multi-body boundary between identical-material adjacent boxes) MUST remain crisp!
  const isoEdges = renderer.render([convexUpright], { azimuth: -Math.PI / 4, elevation: Math.asin(0.4537), projection: 'perspective', theme: 'light', edges: true }, true);
  const isoNoEdges = renderer.render([convexUpright], { azimuth: -Math.PI / 4, elevation: Math.asin(0.4537), projection: 'perspective', theme: 'light', edges: false }, true);
  let capRimEdgePx = 0;
  for (let y = Math.round(H * 0.14); y < Math.round(H * 0.38); y++) {
    for (let x = 20; x < W - 20; x++) {
      const o = (y * W + x) * 4;
      if (isoNoEdges.rgba[o] > 215) continue;
      if (isoNoEdges.rgba[o] - isoEdges.rgba[o] > 18) capRimEdgePx++;
    }
  }
  assert.ok(capRimEdgePx >= 40, `expected crisp top-cap rim crease on vase iso view (#6130), got ${capRimEdgePx} px`);

  const leftBox = studioPreviewMeshesFromBreps([createBoxBrep(24, 24, 30, { origin: [-24.2, -12, 0] })])[0];
  const rightBox = studioPreviewMeshesFromBreps([createBoxBrep(24, 24, 30, { origin: [0.2, -12, 0] })])[0];
  const adjScene = [
    { ...leftBox, color: [0.35, 0.38, 0.42] as const, metallic: 0.05, roughness: 0.35, bodyId: 1 },
    { ...rightBox, color: [0.35, 0.38, 0.42] as const, metallic: 0.05, roughness: 0.35, bodyId: 2 },
  ];
  const adjEdges = renderer.render(adjScene, { azimuth: -Math.PI / 4, elevation: 0.52, theme: 'light', edges: true }, true);
  const adjNoEdges = renderer.render(adjScene, { azimuth: -Math.PI / 4, elevation: 0.52, theme: 'light', edges: false }, true);
  let sharpAndSeamPx = 0;
  for (let i = 0; i < adjEdges.rgba.length; i += 4) {
    if (adjNoEdges.rgba[i] < 215 && adjNoEdges.rgba[i] - adjEdges.rgba[i] > 22) sharpAndSeamPx++;
  }
  assert.ok(sharpAndSeamPx >= 180, `expected crisp sharp corners and inter-body seam on adjacent boxes (#6130), got ${sharpAndSeamPx} px`);
});

test('CPU studio #6185: walnut_oiled dark wood tames 4x+ zebra striping to 2.0-3.0x natural grain while preserving oak_natural (#6007) and continuity', () => {
  // Stepped cylindrical walnut_oiled plinth + dark waist cylinder matching #6185 repro geometry & studio-warm light theme.
  const plinthMesh = studioPreviewMeshesFromBreps([createCylinderBrep(49.5, 18.8, { center: [0, 0, 0] })])[0];
  const waistMesh = studioPreviewMeshesFromBreps([createCylinderBrep(30.8, 16.4, { center: [0, 0, 18.8] })])[0];
  const walnutScene = [
    {
      ...plinthMesh,
      color: [0.0395, 0.0080, 0.0018] as const, // #381606 walnut_oiled
      metallic: 0.0,
      roughness: 0.58,
      finish: 'wood_grain',
      finishScale: 1.5,
      finishStrength: 0.92,
      finishAxis: [1, 0, 0] as const,
      bodyId: 1,
    },
    {
      ...waistMesh,
      color: [0.014, 0.015, 0.017] as const, // aluminum_anodized_black
      metallic: 0.85,
      roughness: 0.36,
      bodyId: 2,
    },
  ];
  const W = 320;
  const H = 240;
  const topRes = renderStudioPreviewRgba(walnutScene, {
    width: W,
    height: H,
    ssaa: 1,
    azimuth: 0,
    elevation: Math.PI / 2 - 1e-4,
    projection: 'orthographic',
    edges: false,
    theme: 'light',
    renderStyle: 'studio-warm',
    groundShadow: false,
    includeMask: true,
  });

  // Measure outer exposed walnut annulus (r/maxR in [0.66, 0.94]) strictly away from the waist cylinder & silhouette.
  const cx = W / 2;
  const cy = H / 2;
  let maxR = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (topRes.mask![(y * W + x) * 4] > 127) {
        const r = Math.hypot(x - cx, y - cy);
        if (r > maxR) maxR = r;
      }
    }
  }
  const lumas: number[] = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const rNorm = Math.hypot(x - cx, y - cy) / Math.max(1, maxR);
      if (rNorm < 0.66 || rNorm > 0.94) continue;
      const o = (y * W + x) * 4;
      if (topRes.mask![o] <= 127) continue;
      lumas.push(0.2126 * topRes.rgba[o] + 0.7152 * topRes.rgba[o + 1] + 0.0722 * topRes.rgba[o + 2]);
    }
  }
  assert.ok(lumas.length > 4000, `expected >4000 walnut annulus pixels, got ${lumas.length}`);
  lumas.sort((a, b) => a - b);
  const p5 = lumas[Math.floor((lumas.length - 1) * 0.05)];
  const median = lumas[Math.floor((lumas.length - 1) * 0.5)];
  const p95 = lumas[Math.floor((lumas.length - 1) * 0.95)];
  const ratio = p95 / Math.max(1e-6, p5);
  const mean = lumas.reduce((s, v) => s + v, 0) / lumas.length;
  const std = Math.sqrt(lumas.reduce((s, v) => s + (v - mean) * (v - mean), 0) / lumas.length);

  assert.ok(p5 >= 25, `expected walnut_oiled p5 >= 25 (no crushed black zebra troughs), got ${p5.toFixed(2)}`);
  assert.ok(median >= 44, `expected walnut_oiled warm median >= 44, got ${median.toFixed(2)}`);
  assert.ok(
    ratio >= 1.6 && ratio <= 3.0,
    `expected walnut_oiled top annulus p95/p5 in [1.6, 3.0] (not 4x+ zebra), got ${ratio.toFixed(2)} (p5=${p5.toFixed(1)}, p95=${p95.toFixed(1)})`,
  );
  assert.ok(std >= 12, `expected walnut_oiled legible wood grain std >= 12, got ${std.toFixed(2)}`);

  // Oak natural (#8c6239, baseLuma ~0.146 -> tLight=1, tDark=0) on the same plinth remains smooth & natural (p95/p5 < 1.8).
  const oakScene = [
    { ...walnutScene[0], color: [0.262, 0.122, 0.041] as const, roughness: 0.60, finishScale: 1.4, finishStrength: 0.85 },
    walnutScene[1],
  ];
  const oakTop = renderStudioPreviewRgba(oakScene, {
    width: W,
    height: H,
    ssaa: 1,
    azimuth: 0,
    elevation: Math.PI / 2 - 1e-4,
    projection: 'orthographic',
    edges: false,
    theme: 'light',
    renderStyle: 'studio-warm',
    groundShadow: false,
    includeMask: true,
  });
  const oakLumas: number[] = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const rNorm = Math.hypot(x - cx, y - cy) / Math.max(1, maxR);
      if (rNorm < 0.66 || rNorm > 0.94) continue;
      const o = (y * W + x) * 4;
      if (oakTop.mask![o] <= 127) continue;
      oakLumas.push(0.2126 * oakTop.rgba[o] + 0.7152 * oakTop.rgba[o + 1] + 0.0722 * oakTop.rgba[o + 2]);
    }
  }
  oakLumas.sort((a, b) => a - b);
  const oP5 = oakLumas[Math.floor((oakLumas.length - 1) * 0.05)];
  const oP95 = oakLumas[Math.floor((oakLumas.length - 1) * 0.95)];
  assert.ok(oP5 > 100 && oP95 / Math.max(1, oP5) < 1.8, `expected oak_natural unchanged natural contrast (p5=${oP5.toFixed(1)}, p95=${oP95.toFixed(1)})`);
});

test('clipMeshWithSectionCap preserves caps across sub-tolerance micro-facets & micro-gaps and renders CPU studio section outline (#6268)', () => {
  // 1. Reproduce the #6268 non-transitive greedy welding failure: a 160x100x40 mm solid (diag ~193 mm,
  //    where legacy diag*1e-5 = 1.93e-3 mm) whose X=0 cut passes through a micro-notched strip with
  //    closely spaced ~0.0019 mm steps (simulating a tilted r=0.01 mm revolved pinhole axis) emitted
  //    in interleaved/shuffled triangle order.
  const buildNotchedSolid = (shuffle: boolean) => {
    // 2D cross-section in YZ extruded along X in [-80, +80]: rectangle Y in [-50, 50], Z in [0, 40]
    // with a fine 10-step micro-notch along the top edge (step ~0.0019 mm near Y=2, Z=40).
    const profile: [number, number][] = [
      [-50, 0],
      [50, 0],
      [50, 40],
      [2.02, 40],
    ];
    const steps = 10;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const y = 2.02 - t * 0.02; // 0.002 mm spacing right at diag*1e-5!
      const z = 40 - 0.01 * Math.sin(t * Math.PI);
      profile.push([y, z]);
    }
    profile.push([1.999, 40], [-50, 40]);

    const n = profile.length;
    const pos: number[] = [];
    const idx: number[] = [];
    // Front cap (x = -80) and back cap (x = +80) vertices
    for (let i = 0; i < n; i++) pos.push(-80, profile[i][0], profile[i][1]);
    for (let i = 0; i < n; i++) pos.push(80, profile[i][0], profile[i][1]);
    // Side quads split into two triangles crossing X=0
    const triList: [number, number, number][] = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a0 = i, b0 = j, a1 = n + i, b1 = n + j;
      triList.push([a0, b0, b1], [a0, b1, a1]);
    }
    // End caps (simple fan from center of box at (-80, 0, 20) and (+80, 0, 20))
    const cNeg = pos.length / 3;
    pos.push(-80, 0, 20);
    const cPos = pos.length / 3;
    pos.push(80, 0, 20);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      triList.push([cNeg, j, i], [cPos, n + i, n + j]);
    }
    if (shuffle) {
      // Deterministic interleaved order that previously caused greedy SpatialWelder2D to assign
      // different IDs to identical coordinates across adjacent micro-facets.
      const reordered: [number, number, number][] = [];
      for (let stride = 0; stride < 5; stride++) {
        for (let k = stride; k < triList.length; k += 5) reordered.push(triList[k]);
      }
      for (const t of reordered) idx.push(t[0], t[1], t[2]);
    } else {
      for (const t of triList) idx.push(t[0], t[1], t[2]);
    }
    return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
  };

  const capAreaYZ = (cap: ReturnType<typeof clipMeshWithSectionCap>['cap']) => {
    let area = 0;
    for (let t = 0; t + 2 < cap.indices.length; t += 3) {
      const i0 = cap.indices[t] * 3, i1 = cap.indices[t + 1] * 3, i2 = cap.indices[t + 2] * 3;
      const e1y = cap.positions[i1 + 1] - cap.positions[i0 + 1];
      const e1z = cap.positions[i1 + 2] - cap.positions[i0 + 2];
      const e2y = cap.positions[i2 + 1] - cap.positions[i0 + 1];
      const e2z = cap.positions[i2 + 2] - cap.positions[i0 + 2];
      area += Math.abs(e1y * e2z - e1z * e2y) * 0.5;
    }
    return area;
  };

  for (const shuffle of [false, true]) {
    const mesh = buildNotchedSolid(shuffle);
    for (const normal of [[-1, 0, 0], [1, 0, 0]] as const) {
      const clipped = clipMeshWithSectionCap(mesh, { normal, offset: 0 });
      assert.equal(clipped.cap.loopCount, 1, `expected 1 watertight loop (shuffle=${shuffle}, normal=${normal.join(',')}), got ${clipped.cap.loopCount}`);
      assert.ok(clipped.cap.triangleCount >= 10, `expected valid triangulated cap, got ${clipped.cap.triangleCount}`);
      const area = capAreaYZ(clipped.cap);
      assert.ok(Math.abs(area - 4000) < 1.0, `expected cap area ~4000 mm^2, got ${area.toFixed(4)}`);
    }
  }

  // 2. Micro-gap open-chain stitching fallback: a 40x30x20 mm box with one vertex perturbed by
  //    0.004 mm on only one side of a shared edge still closes its section cap instead of vanishing.
  const boxBrep = createBoxBrep(40, 30, 20, { origin: [-20, -15, 0] });
  const [boxMesh] = studioPreviewMeshesFromBreps([boxBrep]);
  const crackedPos = new Float32Array(boxMesh.positions);
  // Shift the first vertex near (0, -15, 20) or any x<0 boundary vertex on one triangle by 0.004 mm in Y
  // by duplicating one triangle's vertex so a genuine 0.004 mm crack opens on the X=0 cut.
  const crackedIdx = new Uint32Array(boxMesh.indices);
  const posArr = Array.from(crackedPos);
  for (let t = 0; t + 2 < crackedIdx.length; t += 3) {
    const i0 = crackedIdx[t], i1 = crackedIdx[t + 1], i2 = crackedIdx[t + 2];
    const xs = [posArr[i0 * 3], posArr[i1 * 3], posArr[i2 * 3]];
    if (Math.min(...xs) < -1 && Math.max(...xs) > 1) {
      const newVi = posArr.length / 3;
      posArr.push(posArr[i0 * 3], posArr[i0 * 3 + 1] + 0.004, posArr[i0 * 3 + 2]);
      crackedIdx[t] = newVi;
      break;
    }
  }
  const crackedCut = clipMeshWithSectionCap(
    { positions: new Float32Array(posArr), indices: crackedIdx },
    { normal: [-1, 0, 0], offset: 0 },
  );
  assert.equal(crackedCut.cap.loopCount, 1, 'cracked mesh micro-gap should still close into 1 cap loop');
  const crackedArea = capAreaYZ(crackedCut.cap);
  assert.ok(Math.abs(crackedArea - 600) < 2.0, `expected cracked box X=0 cap area ~600 mm^2, got ${crackedArea.toFixed(4)}`);

  // 3. CPU Studio section outline pass renders bold custom outlineColor pixels around the section cap.
  const baseRender = renderStudioPreviewRgba([boxMesh], {
    width: 240,
    height: 180,
    ssaa: 2,
    theme: 'light',
    azimuth: -Math.PI * 0.25,
    elevation: 0.45,
    section: { normal: [-1, 0, 0], offset: 0, capColor: [0.916, 0.493, 0.039] },
  });
  const outlinedRender = renderStudioPreviewRgba([boxMesh], {
    width: 240,
    height: 180,
    ssaa: 2,
    theme: 'light',
    azimuth: -Math.PI * 0.25,
    elevation: 0.45,
    section: {
      normal: [-1, 0, 0],
      offset: 0,
      capColor: [0.916, 0.493, 0.039],
      outlineColor: [0.013, 0.022, 0.044],
      outlineWidth: 2.2,
    },
  });
  const countCapAndDark = (rgba: Uint8ClampedArray) => {
    let capPx = 0;
    let darkBorderPx = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      if (r > 150 && g > 110 && r - b > 70) capPx++;
      else if (r < 60 && g < 70 && b < 90 && b >= r) darkBorderPx++;
    }
    return { capPx, darkBorderPx };
  };
  const baseStats = countCapAndDark(baseRender.rgba);
  const outStats = countCapAndDark(outlinedRender.rgba);
  assert.ok(outStats.capPx > 500, `expected solid amber section cap pixels > 500, got ${outStats.capPx}`);
  assert.ok(
    outStats.darkBorderPx > baseStats.darkBorderPx + 100,
    `expected explicit section outlineColor to add >100 dark contour pixels (base=${baseStats.darkBorderPx}, outlined=${outStats.darkBorderPx})`,
  );
});

