#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Clean-room generator for #758 PCB-Enclosure mechanical fit specimens & contrast controls.
 *
 * Reuses the #757 synthetic KiCad reference board (`ref-board-v1.step` and
 * `ref-board-v1-missing-model.step`) placed on a BaroCSS-native MIT enclosure datum:
 * - Enclosure Base: 60 x 44 x 16 mm (2 mm floor Z=0..2, 2 mm front wall Y=0..2),
 *   4 asymmetric standoffs (Ø6.0 OD, Ø3.2 bore, top Z=4.0 mm) at MH1..MH4,
 *   centered 10 x 6 mm USB-C cutout at (X=30.0, Z=7.2) in wall Y=0..2 mm.
 * - Enclosure Lid: 60 x 44 x 2 mm at Z=16..18 mm (2.90 mm clearance over U1 top Z=13.1 mm).
 * - PCB placed at [55, 38, 4] mm, rotation [0, 0, 180] deg so J1 faces -Y into wall Y=0..2 mm
 *   and cable insertion runs along +Y toward tip Y=3.0 mm.
 * - Contrast controls: port-occluded enclosure, missing-U2 enclosure, 3.5 mm clear plug spec,
 *   2.0 mm short-nose blocked-shoulder plug spec, and no-plug untested spec.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { checkBrep } from '../../../../barocss-cad/dist/index.js';

const dir = import.meta.dirname;
const KICAD_FIXTURE_DIR = resolve(dir, '../kicad-step-reference');
const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');

const built = await build({
  stdin: {
    contents: `
      export { importStudioStepAssembly } from './src/engine/stepAssembly';
      export { evaluateDoc, partBreps } from './src/engine/evaluate';
    `,
    resolveDir: resolve(dir, '../../..'),
    sourcefile: 'fit-gen-entry.ts',
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  write: false,
});
const { importStudioStepAssembly, evaluateDoc, partBreps } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`
);

function buildEnclosureBaseDoc({ includePortCutout }) {
  const nodes = [];
  const add = node => nodes.push({ ...node, id: `n${nodes.length}` }) - 1;
  const solid = node => ({ node, side: 'solid' });
  const box = (min, max, from, height) => {
    const sk = add({ kind: 'sketch', profile: 'rectangle', min, max });
    return add({ kind: 'extrude', sketch: sk, from, height });
  };

  // Outer shell 60 x 44 x 16 mm, inner cavity 2 mm walls & floor.
  const outer = box([0, 0], [60, 44], 0, 16);
  const cavity = box([2, 2], [58, 42], 2, 16);
  let base = add({ kind: 'difference', parent: solid(outer), tool: solid(cavity) });

  if (includePortCutout) {
    // Centered 10 x 6 mm opening at X=[25..35], Z=[4.2..10.2] through front wall Y=0..2 mm.
    const cutout = box([25, -1], [35, 3], 4.2, 6);
    base = add({ kind: 'difference', parent: solid(base), tool: solid(cutout) });
  }

  // Four asymmetric Ø6.0 mm OD / Ø3.2 mm bore standoffs (Z=2..4 mm) matching MH1..MH4.
  const standoffs = [
    [51, 34],
    [9, 34],
    [51, 7],
    [12, 10],
  ];
  for (const [cx, cy] of standoffs) {
    const bossSk = add({ kind: 'sketch', profile: 'circle', center: [cx, cy], radius: 3.0 });
    const boss = add({ kind: 'extrude', sketch: bossSk, from: 2, height: 2 });
    const boredBoss = add({ kind: 'hole', parent: solid(boss), center: [cx, cy], radius: 1.6, axis: 'z' });
    base = add({ kind: 'union', left: solid(base), right: solid(boredBoss) });
  }

  const doc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes,
    outputs: { [`b${base}`]: solid(base) },
    bodies: { [`b${base}`]: { name: 'Enclosure_Base', color: '#6b869e' } },
    nextId: nodes.length,
  };

  // Strict StudioDoc & B-rep sanity check via model evaluator.
  const evalRes = evaluateDoc(doc, 0);
  if (!evalRes.ok) throw new Error(`Invalid Enclosure_Base doc: ${JSON.stringify(evalRes.error)}`);
  const breps = partBreps(doc);
  if (breps.length !== 1) throw new Error(`Expected 1 output brep, got ${breps.length}`);
  const checked = checkBrep(breps[0].brep, { strict: true });
  if (!checked.valid) {
    throw new Error(`Invalid Enclosure_Base B-rep: ${JSON.stringify(checked.issues)}`);
  }
  return doc;
}

function buildEnclosureLidDoc() {
  const nodes = [
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 44] },
    { id: 'n1', kind: 'extrude', sketch: 0, from: 16, height: 2 },
  ];
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes,
    outputs: { b1: { node: 1, side: 'solid' } },
    bodies: { b1: { name: 'Enclosure_Lid', color: '#8ab4d6', opacity: 0.35 } },
    nextId: 2,
  };
}

function buildAssemblyDoc({ stepFile, includePortCutout }) {
  const stepText = readFileSync(join(KICAD_FIXTURE_DIR, stepFile), 'utf8');
  const imported = importStudioStepAssembly(stepText, stepFile.replace(/\.step$/, ''));
  if (!imported) throw new Error(`Failed to import ${stepFile}`);

  const baseDoc = buildEnclosureBaseDoc({ includePortCutout });
  const lidDoc = buildEnclosureLidDoc();

  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [],
    outputs: {},
    nextId: 0,
    instances: [
      {
        id: 'enc_base',
        name: 'Enclosure_Base',
        doc: baseDoc,
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        grounded: true,
        part: { id: includePortCutout ? 'Enclosure_Base_Nominal' : 'Enclosure_Base_Occluded', rev: '1', source: 'BaroCSS synthetic enclosure' },
      },
      {
        id: 'enc_lid',
        name: 'Enclosure_Lid',
        doc: lidDoc,
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        opacity: 0.35,
        part: { id: 'Enclosure_Lid_Nominal', rev: '1', source: 'BaroCSS synthetic enclosure lid' },
      },
      {
        id: 'pcb_asm',
        name: 'PCB',
        doc: imported.doc,
        position: [55, 38, 4],
        rotation: [0, 0, 180],
        part: { id: 'BaroCSS_RefBoard_v1', rev: '1', source: stepFile },
      },
    ],
  };
}

function makeFitSpec({ id, name, description, cablePlug }) {
  return {
    version: 1,
    specimen: {
      id,
      name,
      description,
      provenance: {
        sourceLicense: 'MIT (clean-room synthetic BaroCSS B-rep fixtures)',
        notes: [
          'Uses barocss-kicad-ref-board-v1 placed at [55, 38, 4] mm, rotation [0, 0, 180] deg.',
          'Front wall Y=0..2 mm with centered 10x6 mm USB-C cutout at (X=30.0, Z=7.2) mm.',
          'Insertion direction +Y, fully seated plug tip Y=3.0 mm (8x4 mm nose, 12x8 mm shoulder).',
        ],
      },
    },
    datum: {
      name: 'Enclosure Standoff Top Z=4.0 mm / Front Wall Y=0..2 mm',
      boardTargetName: 'RefBoard_PCB',
      enclosureBaseTargetName: 'Enclosure_Base',
      enclosureLidTargetName: 'Enclosure_Lid',
      standoffTopZMM: 4.0,
      expectedBoardOriginWorldMM: [55, 38, 4],
      expectedBoardRotationDeg: [0, 0, 180],
      toleranceMM: 0.05,
    },
    mountingHoles: [
      { id: 'MH1', enclosureDatumCenterMM: [51, 34], expectedBoardDiameterMM: 3.2, expectedEnclosureBoreDiameterMM: 3.2, expectedStandoffOuterDiameterMM: 6.0, toleranceMM: 0.05 },
      { id: 'MH2', enclosureDatumCenterMM: [9, 34], expectedBoardDiameterMM: 3.2, expectedEnclosureBoreDiameterMM: 3.2, expectedStandoffOuterDiameterMM: 6.0, toleranceMM: 0.05 },
      { id: 'MH3', enclosureDatumCenterMM: [51, 7], expectedBoardDiameterMM: 3.2, expectedEnclosureBoreDiameterMM: 3.2, expectedStandoffOuterDiameterMM: 6.0, toleranceMM: 0.05 },
      { id: 'MH4', enclosureDatumCenterMM: [12, 10], expectedBoardDiameterMM: 3.2, expectedEnclosureBoreDiameterMM: 3.2, expectedStandoffOuterDiameterMM: 6.0, toleranceMM: 0.05 },
    ],
    lidClearance: {
      lidTargetName: 'Enclosure_Lid',
      tallestComponentRefdes: 'U1',
      minClearanceMM: 1.0,
      expectedLidInnerZMM: 16.0,
      toleranceMM: 0.02,
    },
    connectorPorts: [
      {
        id: 'J1_USB_C',
        connectorRefdes: 'J1',
        panelTargetName: 'Enclosure_Base',
        insertionAxis: '+Y',
        wallSpanMM: [0, 2],
        expectedOpeningCenterUVMM: [30, 7.2],
        expectedOpeningSizeUVMM: [10, 6],
        minPortMarginUVMM: [0.5, 0.5],
        toleranceMM: 0.05,
        ...(cablePlug ? { cablePlug } : {}),
      },
    ],
  };
}

const nominalDoc = buildAssemblyDoc({ stepFile: 'ref-board-v1.step', includePortCutout: true });
const occludedDoc = buildAssemblyDoc({ stepFile: 'ref-board-v1.step', includePortCutout: false });
const missingU2Doc = buildAssemblyDoc({ stepFile: 'ref-board-v1-missing-model.step', includePortCutout: true });

const nominalSpec = makeFitSpec({
  id: 'barocss-pcb-enclosure-fit-nominal-v1',
  name: 'Enclosure Fit Spec · Nominal + 3.5 mm Plug Nose (PASS)',
  description: 'Nominal datum, 4x M3 mounting holes, +2.90 mm lid clearance, 10x6 mm USB-C cutout, and 3.5 mm plug nose (shoulder at Y=-0.5 mm, 0.50 mm clear).',
  cablePlug: {
    id: 'USB_C_PLUG_CLEAR_3P5',
    name: 'Synthetic USB-C Plug (3.5 mm nose, clear)',
    noseSizeUVMM: [8, 4],
    noseLengthMM: 3.5,
    shoulderSizeUVMM: [12, 8],
    shoulderLengthMM: 12,
    seatedTipCoordMM: 3.0,
    minClearanceMM: 0,
  },
});

const passageCenters = [[4, 4], [46, 4], [4, 31], [43, 28]];
const passageSpec = structuredClone(nominalSpec);
passageSpec.specimen.id = 'barocss-pcb-enclosure-fit-through-v1';
passageSpec.specimen.name = 'Enclosure fit with four mounting passages';
passageSpec.mountingHoles.forEach((hole, i) => {
  hole.passage = { centerBoardMM: passageCenters[i], zSpanBoardMM: [0, 1.6], diameterMM: 3 };
});

const shortNoseSpec = makeFitSpec({
  id: 'barocss-pcb-enclosure-fit-short-nose-v1',
  name: 'Enclosure Fit Spec · 2.0 mm Plug Nose Contrast (SHOULDER BLOCKED)',
  description: 'Same 10x6 mm opening & Y=3.0 mm tip, but 2.0 mm nose puts 12x8 mm shoulder at Y=1.0 mm, overlapping wall Y=0..2 mm (36.0 mm³).',
  cablePlug: {
    id: 'USB_C_PLUG_BLOCKED_2P0',
    name: 'Synthetic USB-C Plug (2.0 mm nose, shoulder blocked)',
    noseSizeUVMM: [8, 4],
    noseLengthMM: 2.0,
    shoulderSizeUVMM: [12, 8],
    shoulderLengthMM: 12,
    seatedTipCoordMM: 3.0,
    minClearanceMM: 0,
  },
});

const noPlugSpec = makeFitSpec({
  id: 'barocss-pcb-enclosure-fit-no-plug-v1',
  name: 'Enclosure Fit Spec · No Cable Plug Envelope (PLUG UNTESTED)',
  description: 'Evaluates mounting holes, lid clearance, and panel cutout opening while leaving cable insertion Untested (미검사).',
});

const outputs = {
  'enclosure-ref-v1.bcad': JSON.stringify(nominalDoc, null, 2) + '\n',
  'enclosure-ref-v1-port-occluded.bcad': JSON.stringify(occludedDoc, null, 2) + '\n',
  'enclosure-ref-v1-missing-u2.bcad': JSON.stringify(missingU2Doc, null, 2) + '\n',
  'enclosure-fit-nominal.fit.json': JSON.stringify(nominalSpec, null, 2) + '\n',
  'enclosure-fit-short-nose.fit.json': JSON.stringify(shortNoseSpec, null, 2) + '\n',
  'enclosure-fit-no-plug.fit.json': JSON.stringify(noPlugSpec, null, 2) + '\n',
  'enclosure-fit-passage.fit.json': JSON.stringify(passageSpec, null, 2) + '\n',
};

const hashesSha256 = {};
const byteLengths = {};
for (const [name, text] of Object.entries(outputs)) {
  writeFileSync(join(dir, name), text, 'utf8');
  hashesSha256[name] = sha256(text);
  byteLengths[name] = Buffer.byteLength(text, 'utf8');
}

const provenance = {
  specimenId: 'barocss-pcb-enclosure-fit-v1',
  upstreamBoardSpecimen: 'barocss-kicad-ref-board-v1 (#757)',
  hashesSha256,
  byteLengths,
};
writeFileSync(join(dir, 'PROVENANCE.json'), JSON.stringify(provenance, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ status: 'GENERATED', byteLengths, hashesSha256 }, null, 2));
