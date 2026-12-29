import assert from 'node:assert/strict';
import test from 'node:test';
import { booleanAnalytic } from '@barocss/cad';
import { createBoxBrep, createCylinderBrep } from '@barocss/cad/api';
import {
  ArenaStudioRenderer,
  renderStudioPreview,
  renderStudioPreviewRgba,
  renderStudioTurntableStrip,
  studioPreviewMeshesFromBreps,
} from '../src/index.js';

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
    filStats.mean > 195,
    `expected glowing emissive filament through glass to stay luminous (mean luma=${filStats.mean.toFixed(1)} > 195)`,
  );
});
