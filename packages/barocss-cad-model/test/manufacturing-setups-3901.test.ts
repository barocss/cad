import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateRawSync } from 'node:zlib';
import {
  exportStep,
  inspectStepSemanticPmi,
  verifyAp242SemanticPmi,
} from '@barocss/cad';
import type { StudioDoc } from '../src/doc/types';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { encodeStudioFile } from '../src/engine/container';
import { diagnoseManufacturingSetupParams } from '../src/engine/manufacturingSetupCheck';
import { readStudioDoc } from '../src/engine/migrate';
import { detectSacrificialBridges } from '../src/print/sacrificialBridge';
import { projectViews } from '../src/drawing/project';
import {
  addManufacturingSetup,
  evaluateManufacturingSetup,
  exportManufacturing3mf,
  exportManufacturingLaserOverlay,
  exportManufacturingStl,
  listManufacturingSetups,
  removeManufacturingSetup,
  setActiveManufacturingSetup,
  setSacrificialBridgeState,
  updateManufacturingSetup,
  upsertManufacturingCallout,
  upsertManufacturingModifier,
} from '../src/print/manufacturingSetups';
import { write3mf } from '../src/print/threemf';
import {
  formatManufacturingCalloutLabel,
  manufacturingCalloutsToStepPmi,
  projectManufacturingCalloutsTo2D,
  resolveManufacturingCallouts,
} from '../src/drawing/annotations3d';
import type { ViewPlacement } from '../src/drawing/views';

function assertNear(actual: number, expected: number, tol: number, label: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)} > ${tol})`,
  );
}

/** Minimal ZIP reader for verifying generated .3mf archives (supports stored & raw-deflate entries). */
function unzipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder();
  const out = new Map<string, Uint8Array>();
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, 'valid ZIP EOCD header required');
  const cdOffset = view.getUint32(eocd + 16, true);
  const cdCount = view.getUint16(eocd + 10, true);
  let pos = cdOffset;
  for (let i = 0; i < cdCount; i++) {
    assert.equal(view.getUint32(pos, true), 0x02014b50, 'valid central directory signature');
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = dec.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    assert.equal(view.getUint32(localOffset, true), 0x04034b50, 'valid local file header');
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const raw = bytes.subarray(dataStart, dataStart + compSize);
    const data = method === 0 ? raw : method === 8 ? new Uint8Array(inflateRawSync(raw)) : (() => { throw new Error(`Unsupported ZIP method ${method}`); })();
    out.set(name, data);
  }
  return out;
}

/** Parametric plate with a bottom-entry counterbore through-hole (step at z=cbDepth faces DOWN along -Z). */
function makeCounterborePlateDoc(options: {
  width?: number;
  depth?: number;
  height?: number;
  side?: 'min' | 'max';
  boreRadius?: number;
  cbDiameter?: number;
  cbDepth?: number;
} = {}): StudioDoc {
  const W = options.width ?? 60;
  const D = options.depth ?? 40;
  const H = options.height ?? 12;
  const side = options.side ?? 'min';
  const boreR = options.boreRadius ?? 3;
  const cbD = options.cbDiameter ?? 12;
  const cbDepth = options.cbDepth ?? 5;
  return {
    ...emptyDoc(),
    parameters: { W, D, H, R: boreR, CBD: cbD, CBH: cbDepth },
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, { parameter: 'D' }] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: { parameter: 'H' } },
      {
        id: 'n2',
        kind: 'hole',
        parent: { node: 1, side: 'solid' },
        center: [W / 2, D / 2],
        radius: { parameter: 'R' },
        axis: 'z',
        side,
        counterbore: { diameter: { parameter: 'CBD' }, depth: { parameter: 'CBH' } },
      },
    ],
    outputs: { body: { node: 2, side: 'solid' } },
    bodies: { b1: { material: 'aluminium' } },
  };
}

function binaryStlTriangleCount(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(80, true);
}

test('#3901 AC1: FDM (layerHeightMM=0.2) export-only 1-layer sacrificial bridge on counterbore through-hole (3MF + STL), non-destructive B-Rep, and Auto/On/Off 3-state persistence', async () => {
  let doc = makeCounterborePlateDoc({ width: 60, depth: 40, height: 12, side: 'min', boreRadius: 3, cbDiameter: 12, cbDepth: 5 });
  const evalBefore = evaluateDoc(doc, 0);
  assert.equal(evalBefore.ok, true);
  assert.equal(evalBefore.bodies.length, 1);
  const body = evalBefore.bodies[0];
  const brepBefore = partBreps(doc)[0].brep;
  assert.ok(brepBefore, 'expected exact analytic B-Rep');

  // Snapshot original B-Rep & mesh metrics to prove 100% non-destructive synthesis
  const origFaceCount = brepBefore.faces.length;
  const origVertexCount = brepBefore.vertices.length;
  const origVolume = body.volume!;
  const origMeshTriCount = body.mesh.indices.length / 3;
  const expectedHoleVol = 60 * 40 * 12 - Math.PI * 3 * 3 * 7 - Math.PI * 6 * 6 * 5;
  assertNear(origVolume, expectedHoleVol, 0.2, 'original counterbore through-hole B-Rep volume');

  // Activate FDM setup with layerHeightMM = 0.2
  doc = addManufacturingSetup(doc, {
    id: 'fdm_1',
    name: 'Print, FDM',
    mode: 'fdm',
    active: true,
    layerHeightMM: 0.2,
    nozzleDiameterMM: 0.4,
    buildDirection: [0, 0, 1],
  });

  // 1. Evaluate setup -> auto-detects exact overhanging counterbore step at z=5.0, R_inner=3.0, R_outer=6.0
  const evaluated = evaluateManufacturingSetup(doc, evalBefore.bodies);
  assert.equal(evaluated.diagnostics.length, 0, `unexpected diagnostics: ${JSON.stringify(evaluated.diagnostics)}`);
  assert.equal(evaluated.bridges.length, 1, 'should detect exactly 1 overhanging counterbore bridge');
  assert.equal(evaluated.activeBridges.length, 1);
  const br = evaluated.activeBridges[0];
  assert.equal(br.kind, 'counterbore-step');
  assert.equal(br.state, 'auto');
  assertNear(br.stepElevationMM, 5.0, 1e-6, 'counterbore step elevation');
  assertNear(br.boreRadiusMM, 3.0, 1e-6, 'through-bore inner radius');
  assertNear(br.outerRadiusMM!, 6.0, 1e-6, 'counterbore outer radius');
  assertNear(br.thicknessMM, 0.2, 1e-9, 'sacrificial bridge exact layerHeightMM thickness');

  // Translucent viewport preview overlay
  assert.equal(evaluated.bridgeOverlays.length, 1);
  assert.equal(evaluated.bridgeOverlays[0].active, true);
  assert.ok(evaluated.bridgeOverlays[0].opacity > 0 && evaluated.bridgeOverlays[0].opacity < 0.7);

  // 2. Export 3MF -> contains exact 0.2 mm thick watertight sacrificial bridge object
  const res3mf = await exportManufacturing3mf(doc, evalBefore.bodies, {
    date: new Date('2026-12-15T00:00:00Z'),
  });
  assert.equal(res3mf.ok, true);
  if (!res3mf.ok) return;
  assert.equal(res3mf.bridges.length, 1);
  assertNear(res3mf.bridges[0].maxElevationMM - res3mf.bridges[0].minElevationMM, 0.2, 1e-9, '3MF bridge Z span');
  assert.equal(res3mf.stats.openEdges, 0, 'exported 3MF with bridge must be watertight manifold');
  assert.equal(res3mf.stats.repeatedEdges, 0, 'exported 3MF with bridge must have 0 non-manifold edges');

  const entries = unzipEntries(res3mf.bytes);
  const modelXml = new TextDecoder().decode(entries.get('3D/3dmodel.model')!);
  assert.ok(modelXml.includes('barocss:role">sacrificial-bridge</metadata>'), '3MF XML must tag sacrificial bridge role');
  assert.ok(modelXml.includes('barocss:thicknessMM">0.2</metadata>'), '3MF XML must record exact 0.2 mm thickness');

  // Independently verify every Z coordinate inside the sacrificial bridge mesh in 3D/3dmodel.model spans [5.0, 5.2]
  const bridgeObjMatch = modelXml.match(/<object[^>]*name="Sacrificial Bridge[^"]*"[^>]*>[\s\S]*?<\/object>/);
  assert.ok(bridgeObjMatch, 'expected Sacrificial Bridge <object> in 3D/3dmodel.model');
  const zVals = [...bridgeObjMatch[0].matchAll(/\sz="([^"]+)"/g)].map(m => Number(m[1]));
  assert.ok(zVals.length > 10, 'expected bridge vertices in 3MF XML');
  const minBridgeZ = Math.min(...zVals);
  const maxBridgeZ = Math.max(...zVals);
  assertNear(minBridgeZ, 5.0, 1e-5, '3MF bridge mesh minZ');
  assertNear(maxBridgeZ, 5.2, 1e-5, '3MF bridge mesh maxZ');
  assertNear(maxBridgeZ - minBridgeZ, 0.2, 1e-5, '3MF bridge mesh exact thickness');

  // 3. Export binary STL -> includes synthesized sacrificial bridge triangles
  const resStl = exportManufacturingStl(doc, evalBefore.bodies);
  assert.equal(resStl.ok, true);
  if (!resStl.ok) return;
  assert.equal(resStl.bridges.length, 1);
  assert.ok(resStl.addedBridgeTriangles > 0, 'STL export must include sacrificial bridge triangles');
  assert.equal(binaryStlTriangleCount(resStl.bytes), resStl.totalTriangleCount);

  // Verify original B-Rep & DisplayMesh remained 100% untouched!
  assert.equal(brepBefore.faces.length, origFaceCount, 'original B-Rep face count must not mutate');
  assert.equal(brepBefore.vertices.length, origVertexCount, 'original B-Rep vertex count must not mutate');
  assert.equal(body.mesh.indices.length / 3, origMeshTriCount, 'original DisplayMesh must not mutate');
  const evalAfter = evaluateDoc(doc, 0);
  assert.equal(evalAfter.ok, true);
  assertNear(evalAfter.bodies[0].volume!, origVolume, 1e-6, 're-evaluated original B-Rep volume must remain identical (open through-hole)');

  // 4. Switch bridge state to 'off' -> bridge removed from 3MF & STL AND persists across Safe Save/reopen!
  doc = setSacrificialBridgeState(doc, 'fdm_1', br.holeKey, 'off');
  const evalOff = evaluateManufacturingSetup(doc, evalBefore.bodies);
  assert.equal(evalOff.bridges.length, 1);
  assert.equal(evalOff.bridges[0].state, 'off');
  assert.equal(evalOff.activeBridges.length, 0);

  const res3mfOff = await exportManufacturing3mf(doc, evalBefore.bodies);
  assert.equal(res3mfOff.ok, true);
  if (!res3mfOff.ok) return;
  assert.equal(res3mfOff.bridges.length, 0);
  const xmlOff = new TextDecoder().decode(unzipEntries(res3mfOff.bytes).get('3D/3dmodel.model')!);
  assert.ok(!xmlOff.includes('sacrificial-bridge'), '3MF XML must omit sacrificial bridge when set to Off');

  const resStlOff = exportManufacturingStl(doc, evalBefore.bodies);
  assert.equal(resStlOff.ok, true);
  if (!resStlOff.ok) return;
  assert.equal(resStlOff.addedBridgeTriangles, 0, 'STL export must have 0 bridge triangles when set to Off');

  // Persist 'off' across encodeStudioFile -> readStudioDoc round-trip
  const savedBytes = encodeStudioFile(doc);
  const reloaded = readStudioDoc(new TextDecoder().decode(savedBytes));
  assert.ok('doc' in reloaded, 'Safe Save round-trip must succeed');
  const evalReloaded = evaluateManufacturingSetup(reloaded.doc, evalBefore.bodies);
  assert.equal(evalReloaded.bridges[0].state, 'off');
  assert.equal(evalReloaded.activeBridges.length, 0);

  // 5. Top-facing counterbore (side: 'max' printed +Z) auto-detects 0 bridges;
  //    printing upside-down (buildDirection: [0, 0, -1]) auto-detects 1 bridge at z=7..6.8;
  //    forcing 'on' under +Z also synthesizes a 0.2 mm bridge!
  let topCbDoc = makeCounterborePlateDoc({ side: 'max' });
  const topEv = evaluateDoc(topCbDoc, 0);
  assert.equal(topEv.ok, true);
  const topBrep = partBreps(topCbDoc)[0].brep;
  const topBoreFace = topBrep.faces.find(f => (f.name ?? '').startsWith('n2.') && !(f.name ?? '').includes('cbore') && !(f.name ?? '').includes('seat') && !(f.name ?? '').includes('floor'));
  assert.ok(topBoreFace?.name, `expected bore face on top-counterbore part (faces: ${topBrep.faces.map(f => f.name).join(', ')})`);
  const autoTop = detectSacrificialBridges(topBrep, { layerHeightMM: 0.2, buildDirection: [0, 0, 1] });
  assert.equal(autoTop.activeBridges.length, 0, 'upward-facing counterbore needs no auto bridge');

  const autoFlipped = detectSacrificialBridges(topBrep, { layerHeightMM: 0.2, buildDirection: [0, 0, -1] });
  assert.equal(autoFlipped.activeBridges.length, 1, 'flipped -Z print of top counterbore must auto-detect overhanging bridge');
  assertNear(autoFlipped.activeBridges[0].center[2], 7.0, 1e-5, 'flipped counterbore step Z = 12 - 5 = 7 mm');
  assertNear(autoFlipped.activeBridges[0].thicknessMM, 0.2, 1e-9, 'flipped bridge exact 0.2 mm thickness');

  topCbDoc = addManufacturingSetup(topCbDoc, {
    id: 'fdm_top',
    name: 'FDM Forced',
    mode: 'fdm',
    active: true,
    layerHeightMM: 0.2,
  });
  topCbDoc = setSacrificialBridgeState(topCbDoc, 'fdm_top', topBoreFace.name, 'on');
  const forcedEval = evaluateManufacturingSetup(topCbDoc, topEv.bodies);
  assert.equal(forcedEval.activeBridges.length, 1, 'forced On override must synthesize bridge even on non-overhanging bore');
  assert.equal(forcedEval.activeBridges[0].state, 'on');
  assertNear(forcedEval.activeBridges[0].thicknessMM, 0.2, 1e-9, 'forced bridge thickness');
});

test('#3901 AC2: Support enforcer/blocker, local infill, wall-count & filament modifier volumes export as valid 3MF modifier volumes + Laser overlay SVG', async () => {
  let doc = makeCounterborePlateDoc({ side: 'min' });
  const ev = evaluateDoc(doc, 0);
  assert.equal(ev.ok, true);

  doc = addManufacturingSetup(doc, {
    id: 'fdm_mods',
    name: 'Print, FDM Modifiers',
    mode: 'fdm',
    active: true,
    layerHeightMM: 0.2,
  });
  doc = upsertManufacturingModifier(doc, 'fdm_mods', {
    id: 'mod_sup_enf',
    name: 'Bridge Support Enforcer',
    kind: 'support-enforcer',
    volume: { kind: 'box', center: [30, 20, 4], size: [16, 16, 8] },
  });
  doc = upsertManufacturingModifier(doc, 'fdm_mods', {
    id: 'mod_sup_blk',
    name: 'Thread Keepout Blocker',
    kind: 'support-blocker',
    volume: { kind: 'cylinder', origin: [30, 20, 0], axis: [0, 0, 1], radius: 4, height: 12 },
  });
  doc = upsertManufacturingModifier(doc, 'fdm_mods', {
    id: 'mod_infill',
    name: 'High-Density Boss Zone',
    kind: 'infill',
    infillDensityPct: 60,
    infillPattern: 'gyroid',
    wallLoops: 4,
    volume: { kind: 'box', center: [15, 20, 6], size: [20, 20, 12] },
  });
  doc = upsertManufacturingModifier(doc, 'fdm_mods', {
    id: 'mod_fil',
    name: 'Top Accent Face',
    kind: 'filament',
    filamentSlot: 2,
    color: '#E63946',
    material: 'PETG',
    volume: { kind: 'face-region', faceKey: 'n1.top', offsetMM: 0, depthMM: 0.6 },
  });

  const res = await exportManufacturing3mf(doc, ev.bodies, {
    date: new Date('2026-12-15T00:00:00Z'),
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.modifiers.length, 4, 'all 4 FDM modifiers must resolve into watertight modifier volumes');
  assert.equal(res.stats.openEdges, 0, 'all exported body + bridge + modifier meshes must be watertight manifold');
  assert.equal(res.stats.repeatedEdges, 0);

  const entries = unzipEntries(res.bytes);
  const modelXml = new TextDecoder().decode(entries.get('3D/3dmodel.model')!);
  const slicerCfg = new TextDecoder().decode(entries.get('Metadata/Slic3r_PE_model.config')!);
  const manifest = JSON.parse(new TextDecoder().decode(entries.get('Metadata/barocss_manufacturing.json')!)) as {
    modifierVolumes: { id: string; kind: string; slicerVolumeType: string; settings: Record<string, string>; signedVolumeMM3: number }[];
  };

  // Verify 3MF <object type="other"> and <metadatagroup> attributes
  assert.ok(modelXml.includes('type="other" name="Bridge Support Enforcer"'), 'support enforcer emitted as 3MF modifier object');
  assert.ok(modelXml.includes('type="other" name="Thread Keepout Blocker"'), 'support blocker emitted as 3MF modifier object');
  assert.ok(modelXml.includes('barocss:fill_density">60%</metadata>'), 'infill density metadata present');
  assert.ok(modelXml.includes('barocss:fill_pattern">gyroid</metadata>'), 'infill pattern metadata present');
  assert.ok(modelXml.includes('barocss:perimeters">4</metadata>'), 'wall loop count metadata present');
  assert.ok(modelXml.includes('barocss:extruder">2</metadata>'), 'filament slot metadata present');

  // Verify slicer-compatible Slic3r_PE_model.config XML
  assert.ok(slicerCfg.includes('key="type" value="support_enforcer"'));
  assert.ok(slicerCfg.includes('key="type" value="support_blocker"'));
  assert.ok(slicerCfg.includes('key="fill_density" value="60%"'));
  assert.ok(slicerCfg.includes('key="perimeters" value="4"'));
  assert.ok(slicerCfg.includes('key="extruder" value="2"'));

  // Verify filament face-region modifier extruded inward into top skin [11.4, 12.0] so slicers intersect the top layers
  const filMod = res.modifiers.find(m => m.id === 'mod_fil')!;
  const filZs: number[] = [];
  for (let i = 2; i < filMod.positions.length; i += 3) filZs.push(filMod.positions[i]);
  assertNear(Math.min(...filZs), 11.4, 1e-4, 'inward top-skin filament modifier minZ = 12 - 0.6');
  assertNear(Math.max(...filZs), 12.0, 1e-4, 'inward top-skin filament modifier maxZ = 12.0');

  // Verify structured manifest
  assert.equal(manifest.modifierVolumes.length, 4);
  for (const mv of manifest.modifierVolumes) {
    assert.ok(mv.signedVolumeMM3 > 0, `modifier ${mv.id} must have positive volume`);
  }

  // Verify Laser setup overlay export (ENGRAVE & KERF SVG layers)
  doc = addManufacturingSetup(doc, {
    id: 'laser_1',
    name: 'Laser Cut',
    mode: 'laser',
    kerfMM: 0.15,
    modifiers: [
      {
        id: 'l_eng',
        kind: 'laser-engrave',
        laserLayer: 'ENGRAVE_LOGO',
        laserPowerPct: 35,
        volume: { kind: 'box', center: [30, 20, 6], size: [20, 10, 1] },
      },
      {
        id: 'l_kerf',
        kind: 'laser-kerf',
        laserLayer: 'KERF_OUTER',
        kerfMM: 0.15,
        volume: { kind: 'face-region', faceKey: 'n1.top', depthMM: 0.5 },
      },
    ],
  });
  const laserOut = exportManufacturingLaserOverlay(doc, ev.bodies, { setupId: 'laser_1' });
  assert.equal(laserOut.kerfMM, 0.15);
  assert.deepEqual(laserOut.layers.sort(), ['ENGRAVE_LOGO', 'KERF_OUTER']);
  assert.ok(laserOut.svg.includes('<g id="ENGRAVE_LOGO"'));
  assert.ok(laserOut.svg.includes('<g id="KERF_OUTER"'));
});

test('#3901 AC3: 3D TopoKey callouts (Ra, kerf, fit-tolerance) survive upstream dimension edits, multi-setup switching (FDM <-> CNC), 2D drawing reuse, STEP AP242 PMI round-trip & Safe Save', () => {
  let doc = makeCounterborePlateDoc({ width: 60, depth: 40, height: 12, side: 'min' });

  // Add both "Print, FDM" and "CNC" setups on the SAME design timeline
  doc = addManufacturingSetup(doc, {
    id: 'setup_fdm',
    name: 'Print, FDM',
    mode: 'fdm',
    active: true,
    layerHeightMM: 0.2,
  });
  doc = addManufacturingSetup(doc, {
    id: 'setup_cnc',
    name: 'CNC',
    mode: 'cnc',
    active: false,
    minToolRadiusMM: 2.0,
    stockAllowanceMM: 0.5,
  });

  // Discover exact persistent TopoKeys from initial evaluated B-Rep
  const initialBrep = partBreps(doc)[0].brep;
  const initialBridges = detectSacrificialBridges(initialBrep, { layerHeightMM: 0.2 });
  assert.equal(initialBridges.activeBridges.length, 1);
  const boreTopoKey = initialBridges.activeBridges[0].boreFaceKey;
  const sideFaceKey = initialBrep.faces.find(f => (f.name ?? '').startsWith('n1.') && f.name !== 'n1.top' && f.name !== 'n1.bottom')!.name!;
  const topEdgeTopoKey = `n1.top|${sideFaceKey}`;

  // Attach Ra (face), fit-tolerance (bore), and kerf (edge) callouts to CNC setup
  doc = upsertManufacturingCallout(doc, 'setup_cnc', {
    id: 'c_ra',
    kind: 'surface-roughness',
    anchor: { kind: 'face', topoKey: 'n1.top' },
    raUm: 1.6,
    machiningRequired: true,
  });
  doc = upsertManufacturingCallout(doc, 'setup_cnc', {
    id: 'c_fit',
    kind: 'fit-tolerance',
    anchor: { kind: 'hole', topoKey: boreTopoKey },
    nominalMM: 6,
    fitClass: 'H7',
    plusToleranceMM: 0.012,
    minusToleranceMM: 0,
  });
  doc = upsertManufacturingCallout(doc, 'setup_cnc', {
    id: 'c_kerf',
    kind: 'kerf',
    anchor: { kind: 'edge', topoKey: topEdgeTopoKey },
    kerfMM: 0.15,
    kerfSide: 'outside',
  });

  assert.equal(listManufacturingSetups(doc).length, 2);

  // Switch active setup: FDM -> CNC
  doc = setActiveManufacturingSetup(doc, 'setup_cnc');
  const evBefore = evaluateDoc(doc, 0);
  assert.equal(evBefore.ok, true);

  const resolvedBefore = resolveManufacturingCallouts(doc, evBefore.bodies);
  assert.equal(resolvedBefore.setupId, 'setup_cnc');
  assert.equal(resolvedBefore.resolvedCount, 3, `all 3 callouts must resolve: ${JSON.stringify(resolvedBefore.diagnostics)}`);
  assert.equal(resolvedBefore.unresolvedCount, 0);

  const raBefore = resolvedBefore.callouts.find(c => c.id === 'c_ra')!;
  const fitBefore = resolvedBefore.callouts.find(c => c.id === 'c_fit')!;
  const kerfBefore = resolvedBefore.callouts.find(c => c.id === 'c_kerf')!;
  assert.equal(raBefore.text, 'Ra 1.6 µm (machined)');
  assert.equal(fitBefore.text, 'Ø6 H7 (+0.012 / 0)');
  assert.equal(kerfBefore.text, 'Kerf 0.15 mm (outside)');
  assertNear(raBefore.anchorPointMM![2], 12.0, 1e-4, 'initial top-face Ra anchor Z = 12 mm');
  assertNear(kerfBefore.anchorPointMM![2], 12.0, 1e-4, 'initial top-edge Kerf anchor Z = 12 mm');

  // Edit upstream parametric dimensions (W: 60 -> 80, H: 12 -> 20) — callouts MUST track automatically via TopoKey!
  const editedDoc: StudioDoc = {
    ...doc,
    parameters: { ...doc.parameters, W: 80, H: 20 },
  };
  const evEdited = evaluateDoc(editedDoc, 0);
  assert.equal(evEdited.ok, true);

  const resolvedAfter = resolveManufacturingCallouts(editedDoc, evEdited.bodies);
  assert.equal(resolvedAfter.resolvedCount, 3, 'all 3 TopoKey callouts must survive upstream parametric edit');
  assert.equal(resolvedAfter.unresolvedCount, 0);
  const raAfter = resolvedAfter.callouts.find(c => c.id === 'c_ra')!;
  const kerfAfter = resolvedAfter.callouts.find(c => c.id === 'c_kerf')!;
  assertNear(raAfter.anchorPointMM![2], 20.0, 1e-4, 'updated top-face Ra anchor Z tracks H = 20 mm');
  assertNear(kerfAfter.anchorPointMM![2], 20.0, 1e-4, 'updated top-edge Kerf anchor Z tracks H = 20 mm');

  // 2D Drawing reuse: project resolved 3D callouts onto a top orthographic drawing view
  const brep = partBreps(editedDoc)[0].brep;
  const projected = projectViews([brep], undefined, { views: ['top'] });
  assert.equal(projected.ok, true);
  if (!projected.ok) return;
  const proj = projected.views.top;
  const vp: ViewPlacement = {
    id: 'top',
    scale: 1,
    origin: [50, 50],
    box: [0, 0, 80, 40],
  };
  const drawingCallouts = projectManufacturingCalloutsTo2D(resolvedAfter.callouts, vp, proj);
  assert.equal(drawingCallouts.length, 3, 'all 3 resolved 3D callouts must project cleanly to 2D drawing');
  assert.ok(drawingCallouts.some(c => c.id === 'c_ra' && c.text === 'Ra 1.6 µm (machined)' && c.facingView));

  // ISO 10303-242 STEP AP242 semantic PMI round-trip verification!
  const stepCallouts = manufacturingCalloutsToStepPmi(resolvedAfter.callouts, { brepIndex: 0 });
  assert.equal(stepCallouts.length, 3);
  const stepText = exportStep(brep, {
    name: 'bracket_cnc',
    semanticPmi: { manufacturingCallouts: stepCallouts },
  });
  assert.ok(stepText.includes("FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF"), 'must write AP242 schema');
  const pmiReport = inspectStepSemanticPmi(stepText);
  assert.equal(pmiReport.isAp242, true);
  assert.equal(pmiReport.invalidEntries.length, 0, `unexpected invalid PMI entries: ${JSON.stringify(pmiReport.invalidEntries)}`);
  assert.equal(pmiReport.manufacturingCallouts?.length, 3);
  const pmiFit = pmiReport.manufacturingCallouts!.find(c => c.kind === 'fit-tolerance')!;
  assertNear(pmiFit.nominalMM!, 6, 1e-6, 'AP242 PMI fit nominalMM');
  assertNear(pmiFit.plusToleranceMM!, 0.012, 1e-6, 'AP242 PMI fit plusToleranceMM');
  assertNear(pmiFit.minusToleranceMM!, 0, 1e-6, 'AP242 PMI fit minusToleranceMM');

  const verification = verifyAp242SemanticPmi(stepText, {
    manufacturingCallouts: [
      { targetFaceName: 'n1.top', kind: 'surface-roughness', raUm: 1.6, label: 'Ra 1.6 µm (machined)' },
      { targetFaceName: boreTopoKey, kind: 'fit-tolerance', fitClass: 'H7' },
      { targetFaceName: 'n1.top', kind: 'kerf', kerfMM: 0.15 },
    ],
  });
  assert.equal(verification.verified, true, `AP242 PMI mismatches: ${JSON.stringify(verification.mismatches)}`);

  // Safe Save -> readStudioDoc round-trip & switching back to FDM setup
  const saved = encodeStudioFile(editedDoc);
  const loaded = readStudioDoc(new TextDecoder().decode(saved));
  assert.ok('doc' in loaded);
  assert.equal(loaded.doc.manufacturingSetups?.length, 2);
  assert.equal(loaded.doc.manufacturingSetups?.find(s => s.active)?.id, 'setup_cnc');

  const switchedBack = setActiveManufacturingSetup(loaded.doc, 'setup_fdm');
  const fdmEval = evaluateManufacturingSetup(switchedBack, evEdited.bodies);
  assert.equal(fdmEval.setup?.id, 'setup_fdm');
  assert.equal(fdmEval.activeBridges.length, 1, 'switching back to FDM setup re-enables sacrificial bridge automatically');

  // Remove one setup cleanly
  const afterRemove = removeManufacturingSetup(switchedBack, 'setup_cnc');
  assert.equal(afterRemove.manufacturingSetups?.length, 1);
  assert.equal(formatManufacturingCalloutLabel({ id: 'x', kind: 'draft-note', anchor: { kind: 'face', topoKey: 'n1.side[e1]' }, draftAngleDeg: 2.5 }), 'Draft 2.5°');
});

test('#3901 AC4: Non-existent TopoKey references & non-finite/invalid layerHeightMM return clear diagnostic warnings without crashing', async () => {
  let doc = makeCounterborePlateDoc({ side: 'min' });
  const ev = evaluateDoc(doc, 0);
  assert.equal(ev.ok, true);

  const docBrep = partBreps(doc)[0].brep;

  // 1. Non-finite / non-positive layerHeightMM values never crash detection, evaluation, 3MF, or STL export
  for (const badLayerHeight of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -0.2]) {
    const det = detectSacrificialBridges(docBrep, {
      layerHeightMM: badLayerHeight,
      setupId: 'bad_fdm',
      mode: 'fdm',
    });
    assert.equal(det.activeBridges.length, 0);
    assert.ok(
      det.diagnostics.some(d => d.code === 'INVALID_LAYER_HEIGHT' && d.severity === 'warning'),
      `layerHeightMM=${String(badLayerHeight)} must emit INVALID_LAYER_HEIGHT warning`,
    );

    const badDoc = addManufacturingSetup(doc, {
      id: 'bad_fdm',
      name: 'Bad FDM',
      mode: 'fdm',
      active: true,
      layerHeightMM: badLayerHeight,
      sacrificialBridges: [{ holeKey: 'ghost.bore', state: 'on' }],
      modifiers: [
        { id: 'm_ghost', kind: 'filament', volume: { kind: 'face-region', faceKey: 'ghost.face', depthMM: 1 } },
      ],
      callouts: [
        { id: 'c_ghost_face', kind: 'surface-roughness', anchor: { kind: 'face', topoKey: 'missing.top' }, raUm: 3.2 },
        { id: 'c_ghost_edge', kind: 'kerf', anchor: { kind: 'edge', topoKey: 'missingA|missingB' }, kerfMM: 0.2 },
      ],
    });

    const evalRes = evaluateManufacturingSetup(badDoc, ev.bodies);
    assert.equal(evalRes.activeBridges.length, 0);
    assert.ok(evalRes.diagnostics.some(d => d.code === 'INVALID_LAYER_HEIGHT'));
    assert.ok(evalRes.diagnostics.some(d => d.code === 'UNRESOLVED_TOPO_KEY' && d.topoKey === 'ghost.face'));
    assert.ok(evalRes.diagnostics.some(d => d.code === 'UNRESOLVED_TOPO_KEY' && d.topoKey === 'missing.top'));
    assert.ok(evalRes.diagnostics.some(d => d.code === 'UNRESOLVED_TOPO_KEY' && d.topoKey === 'missingA|missingB'));

    const res3mf = await exportManufacturing3mf(badDoc, ev.bodies);
    assert.equal(res3mf.ok, true, '3MF export must degrade cleanly with warnings instead of crashing');
    if (res3mf.ok) {
      assert.equal(res3mf.bridges.length, 0);
      assert.ok(res3mf.diagnostics.some(d => d.code === 'INVALID_LAYER_HEIGHT'));
    }

    const resStl = exportManufacturingStl(badDoc, ev.bodies);
    assert.equal(resStl.ok, true, 'STL export must degrade cleanly with warnings instead of crashing');
    if (resStl.ok) {
      assert.equal(resStl.addedBridgeTriangles, 0);
      assert.ok(resStl.diagnostics.some(d => d.code === 'INVALID_LAYER_HEIGHT'));
    }
  }

  // 2. Valid layerHeightMM with non-existent sacrificial bridge TopoKey override emits UNRESOLVED_TOPO_KEY warning
  doc = addManufacturingSetup(doc, {
    id: 'fdm_bad_key',
    name: 'FDM Missing Key',
    mode: 'fdm',
    active: true,
    layerHeightMM: 0.2,
    sacrificialBridges: [{ holeKey: 'does_not_exist.bore', state: 'on' }],
  });
  const evalMissing = evaluateManufacturingSetup(doc, ev.bodies);
  assert.ok(
    evalMissing.diagnostics.some(d => d.code === 'UNRESOLVED_TOPO_KEY' && d.topoKey === 'does_not_exist.bore'),
    'missing sacrificial bridge TopoKey must emit structured UNRESOLVED_TOPO_KEY warning',
  );

  // 3. Structural Safe Save & Load symmetry rejects corrupt container payloads
  const corruptDoc = {
    ...emptyDoc(),
    manufacturingSetups: [{ id: 's1', name: 'Broken', mode: 'invalid-mode' }],
  } as unknown as StudioDoc;
  assert.throws(
    () => encodeStudioFile(corruptDoc),
    (err: unknown) => (err as { code?: string })?.code === 'MFG_SETUP_INVALID',
  );
  const corruptLoaded = readStudioDoc(JSON.stringify(corruptDoc));
  assert.ok('error' in corruptLoaded && corruptLoaded.error.includes('MFG_SETUP_INVALID'));
});

test('#3901 peer-review hardening: CRUD parity, 3MF objectType/ZIP guards, forced-bore axial containment, and AP242 enum whitelists', async () => {
  // 1. CRUD <-> Safe Save validation parity
  let doc = makeCounterborePlateDoc({ side: 'max' });
  doc = addManufacturingSetup(doc, { id: 'fdm_1', name: 'FDM', mode: 'fdm', active: true, layerHeightMM: 0.2 });

  assert.throws(
    () => updateManufacturingSetup(doc, 'fdm_1', { name: '   ' }),
    (err: unknown) => (err as { code?: string })?.code === 'MFG_SETUP_INVALID',
    'empty name must be rejected by updateManufacturingSetup',
  );
  assert.throws(
    () => setSacrificialBridgeState(doc, 'fdm_1', 'bore.1', 'maybe' as unknown as 'auto'),
    (err: unknown) => (err as { code?: string })?.code === 'MFG_SETUP_INVALID',
    'invalid bridge state must be rejected by setSacrificialBridgeState',
  );
  assert.throws(
    () => upsertManufacturingModifier(doc, 'fdm_1', {
      id: 'm_bad',
      kind: 'bogus-kind' as unknown as 'infill',
      volume: { kind: 'box', center: [0, 0, 0], size: [5, 5, 5] },
    }),
    (err: unknown) => (err as { code?: string })?.code === 'MFG_SETUP_INVALID',
    'invalid modifier kind must be rejected by upsertManufacturingModifier',
  );
  assert.throws(
    () => upsertManufacturingCallout(doc, 'fdm_1', {
      id: 'c_bad',
      kind: 'surface-roughness',
      anchor: { kind: 'face', topoKey: '   ' },
    }),
    (err: unknown) => (err as { code?: string })?.code === 'MFG_SETUP_INVALID',
    'empty callout topoKey must be rejected by upsertManufacturingCallout',
  );

  // 2. 3MF objectType whitelist & ZIP backslash guard
  const triPos = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]);
  const triIdx = new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]);
  const badType = await write3mf({
    title: 'BadType',
    objects: [{ name: 'part', material: 'PLA', color: '#8899AA', positions: triPos, indices: triIdx, objectType: 'model" injected="1' as unknown as 'model' }],
    items: [{ object: 0 }],
  });
  assert.ok('error' in badType && badType.error.includes('unsupported 3MF objectType'));

  const badZip = await write3mf({
    title: 'BadZip',
    objects: [{ name: 'part', material: 'PLA', color: '#8899AA', positions: triPos, indices: triIdx }],
    items: [{ object: 0 }],
    extraFiles: [{ name: 'Metadata\\evil.config', data: new TextEncoder().encode('x') }],
  });
  assert.ok('error' in badZip && badZip.error.includes('invalid or reserved'));

  // 3. Forced bridge on top planar face whose bore extends BELOW zStep stays inside [0, 12]
  const brep = partBreps(doc)[0].brep;
  const detForced = detectSacrificialBridges(brep, {
    mode: 'fdm',
    layerHeightMM: 0.2,
    buildDirection: [0, 0, 1],
    overrides: [{ holeKey: 'n1.top', state: 'on' }],
  });
  assert.equal(detForced.activeBridges.length, 1, 'forcing top face with adjacent bore below zStep must resolve 1 bridge');
  const forcedBridge = detForced.activeBridges[0];
  assert.ok(
    forcedBridge.stepElevationMM >= -1e-4 && forcedBridge.stepElevationMM + forcedBridge.thicknessMM <= 12 + 1e-4,
    `forced bridge membrane [${forcedBridge.stepElevationMM}, ${forcedBridge.stepElevationMM + forcedBridge.thicknessMM}] must remain strictly inside bore axial span [0, 12]`,
  );

  // 4. STEP AP242 enum whitelists reject corrupted callout_kind / setup_mode / kerf_side
  const stepText = exportStep(brep, {
    name: 'enum_check',
    semanticPmi: {
      manufacturingCallouts: [
        {
          kind: 'kerf',
          label: 'Kerf 0.15 mm',
          setupMode: 'laser',
          kerfMM: 0.15,
          kerfSide: 'outside',
          targetFaceId: 'n1.top',
        },
      ],
    },
  });
  const poisonedKind = stepText.replace("('callout_kind','kerf')", "('callout_kind','malicious-kind')");
  const reportKind = inspectStepSemanticPmi(poisonedKind);
  assert.equal(reportKind.manufacturingCallouts, undefined, 'corrupted callout_kind must be excluded');
  assert.ok(reportKind.invalidEntries.some(e => e.reason.includes('unsupported callout_kind')));

  const poisonedMode = stepText.replace("('setup_mode','laser')", "('setup_mode','plasma')");
  const reportMode = inspectStepSemanticPmi(poisonedMode);
  assert.equal(reportMode.manufacturingCallouts, undefined, 'corrupted setup_mode must be excluded');
  assert.ok(reportMode.invalidEntries.some(e => e.reason.includes('unsupported setup_mode')));

  const poisonedSide = stepText.replace("('kerf_side','outside')", "('kerf_side','diagonal')");
  const reportSide = inspectStepSemanticPmi(poisonedSide);
  assert.equal(reportSide.manufacturingCallouts, undefined, 'corrupted kerf_side must be excluded');
  assert.ok(reportSide.invalidEntries.some(e => e.reason.includes('unsupported kerf_side')));
});

test('#4060 regression: malformed modifier.volume & callout.anchor.offsetMM never throw TypeError or emit NaN vertices/leaders, and Safe Save/CRUD reject corrupt schemas', async () => {
  const baseDoc = makeCounterborePlateDoc({ side: 'min' });
  const ev = evaluateDoc(baseDoc, 0);
  assert.equal(ev.ok, true);

  // 1. Direct in-memory malformed setup (bypassing Safe Save / CRUD) must honor non-throwing diagnostic contract
  const malformedSetup = {
    id: 'fdm_malformed_4060',
    name: 'Malformed Vectors & Missing Keys',
    mode: 'fdm' as const,
    active: true,
    layerHeightMM: 0.2,
    modifiers: [
      { id: 'm_face_missing', kind: 'infill', volume: { kind: 'face-region' } },
      { id: 'm_face_num', kind: 'infill', volume: { kind: 'face-region', faceKey: 12345 } },
      { id: 'm_box_missing', kind: 'infill', volume: { kind: 'box' } },
      { id: 'm_box_short', kind: 'infill', volume: { kind: 'box', center: [10, 20], size: [5, 5] } },
      { id: 'm_box_bad_rot', kind: 'infill', volume: { kind: 'box', center: [10, 20, 5], size: [5, 5, 5], rotation: [15, 30] } },
      { id: 'm_cyl_missing', kind: 'support-enforcer', volume: { kind: 'cylinder', radius: 4, height: 10 } },
      { id: 'm_cyl_short', kind: 'support-enforcer', volume: { kind: 'cylinder', origin: [10, 20], axis: [0, 1], radius: 4, height: 10 } },
      // One valid box modifier to prove valid entries still resolve cleanly without NaN contamination
      { id: 'm_valid', kind: 'infill', infillDensityPct: 50, volume: { kind: 'box', center: [30, 20, 6], size: [10, 10, 6] } },
    ],
    callouts: [
      { id: 'c_off_non_array', kind: 'surface-roughness', anchor: { kind: 'face', topoKey: 'n1.top', offsetMM: 'bad' }, raUm: 1.6 },
      { id: 'c_off_short', kind: 'surface-roughness', anchor: { kind: 'face', topoKey: 'n1.top', offsetMM: [1, 2] }, raUm: 3.2 },
      { id: 'c_off_valid', kind: 'surface-roughness', anchor: { kind: 'face', topoKey: 'n1.top', offsetMM: [0, 0, 8] }, raUm: 0.8 },
    ],
  } as unknown as NonNullable<StudioDoc['manufacturingSetups']>[number];

  const paramDiags = diagnoseManufacturingSetupParams(malformedSetup);
  for (const modId of ['m_face_missing', 'm_face_num', 'm_box_missing', 'm_box_short', 'm_box_bad_rot', 'm_cyl_missing', 'm_cyl_short']) {
    assert.ok(
      paramDiags.some(d => d.code === 'INVALID_MODIFIER_VOLUME' && d.targetId === modId),
      `diagnoseManufacturingSetupParams must emit INVALID_MODIFIER_VOLUME for ${modId}`,
    );
  }
  for (const callId of ['c_off_non_array', 'c_off_short']) {
    assert.ok(
      paramDiags.some(d => d.code === 'INVALID_CALLOUT_VALUE' && d.targetId === callId),
      `diagnoseManufacturingSetupParams must emit INVALID_CALLOUT_VALUE for ${callId}`,
    );
  }

  const malformedDoc: StudioDoc = {
    ...baseDoc,
    manufacturingSetups: [malformedSetup],
  };

  // Non-throwing evaluation: only the 1 valid modifier resolves, with strictly finite vertices
  const evaluated = evaluateManufacturingSetup(malformedDoc, ev.bodies);
  assert.equal(evaluated.modifiers.length, 1, 'only the valid box modifier should emit geometry');
  assert.equal(evaluated.modifiers[0].id, 'm_valid');
  for (let i = 0; i < evaluated.modifiers[0].positions.length; i++) {
    assert.ok(Number.isFinite(evaluated.modifiers[0].positions[i]), 'resolved modifier vertex must be finite');
  }
  assert.ok(
    evaluated.diagnostics.some(d => d.code === 'INVALID_MODIFIER_VOLUME' && d.targetId === 'm_face_missing'),
    'evaluateManufacturingSetup must surface INVALID_MODIFIER_VOLUME diagnostics without throwing',
  );

  // Non-throwing callout resolution: invalid offsetMM falls back to finite default leader offset
  const resolvedCallouts = resolveManufacturingCallouts(malformedDoc, ev.bodies, { setupId: 'fdm_malformed_4060', defaultLeaderLengthMM: 10 });
  assert.equal(resolvedCallouts.resolvedCount, 3);
  for (const rc of resolvedCallouts.callouts) {
    assert.equal(rc.resolved, true);
    assert.ok(rc.leaderPointMM && rc.leaderPointMM.length === 3 && rc.leaderPointMM.every(Number.isFinite), `callout ${rc.id} must have finite 3D leaderPointMM`);
  }
  const cNonArr = resolvedCallouts.callouts.find(c => c.id === 'c_off_non_array')!;
  const cShort = resolvedCallouts.callouts.find(c => c.id === 'c_off_short')!;
  // Top face normal is [0, 0, +1], so default fallback leader offset adds +10 mm in Z
  assertNear(cNonArr.leaderPointMM![2] - cNonArr.anchorPointMM![2], 10, 1e-4, 'non-array offsetMM falls back to default leader length');
  assertNear(cShort.leaderPointMM![2] - cShort.anchorPointMM![2], 10, 1e-4, 'length-2 offsetMM falls back to default leader length');

  // Non-throwing 3MF export: zero NaN vertices across exported modifiers
  const res3mf = await exportManufacturing3mf(malformedDoc, ev.bodies);
  assert.equal(res3mf.ok, true, '3MF export must degrade cleanly on malformed modifiers without throwing');
  if (res3mf.ok) {
    assert.equal(res3mf.modifiers.length, 1);
    assert.equal(res3mf.stats.openEdges, 0);
  }

  // 2. Structural validation symmetry: Safe Save, Safe Load & CRUD reject missing/short volume vectors & invalid offsetMM
  const corruptCases: readonly { label: string; setup: Record<string, unknown> }[] = [
    {
      label: 'face-region missing faceKey',
      setup: { id: 's1', name: 'S', mode: 'fdm', modifiers: [{ id: 'm1', kind: 'infill', volume: { kind: 'face-region' } }] },
    },
    {
      label: 'box short center/size',
      setup: { id: 's2', name: 'S', mode: 'fdm', modifiers: [{ id: 'm1', kind: 'infill', volume: { kind: 'box', center: [10, 20], size: [5, 5] } }] },
    },
    {
      label: 'cylinder short origin/axis',
      setup: { id: 's3', name: 'S', mode: 'fdm', modifiers: [{ id: 'm1', kind: 'infill', volume: { kind: 'cylinder', origin: [0, 0], axis: [0, 1], radius: 3, height: 5 } }] },
    },
    {
      label: 'callout short offsetMM',
      setup: { id: 's4', name: 'S', mode: 'fdm', callouts: [{ id: 'c1', kind: 'surface-roughness', anchor: { kind: 'face', topoKey: 'n1.top', offsetMM: [1, 2] }, raUm: 1.6 }] },
    },
  ];
  for (const tc of corruptCases) {
    const corrupt = { ...emptyDoc(), manufacturingSetups: [tc.setup] } as unknown as StudioDoc;
    assert.throws(
      () => encodeStudioFile(corrupt),
      (err: unknown) => (err as { code?: string })?.code === 'MFG_SETUP_INVALID',
      `Safe Save must reject ${tc.label}`,
    );
    const loaded = readStudioDoc(JSON.stringify(corrupt));
    assert.ok('error' in loaded && loaded.error.includes('MFG_SETUP_INVALID'), `Safe Load must reject ${tc.label}`);
    assert.throws(
      () => addManufacturingSetup(baseDoc, tc.setup as unknown as NonNullable<StudioDoc['manufacturingSetups']>[number]),
      (err: unknown) => (err as { code?: string })?.code === 'MFG_SETUP_INVALID',
      `addManufacturingSetup must reject ${tc.label}`,
    );
  }
});
