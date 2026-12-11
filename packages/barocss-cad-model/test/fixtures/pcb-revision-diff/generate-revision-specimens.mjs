#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Clean-room generator for #759 PCB Stage 3 revision diff, replacement & ambiguity safety specimens.
 *
 * Reuses the #757 synthetic KiCad reference board geometry (50x35x1.6 mm chamfered FR4,
 * 4x Ø3.2 mm M3 mounting holes, USB-C J1, Tall Module U1, reused K1/K2, Sensor U2):
 * - `ref-board-v2.step` (Rev 2, same bottom-left [0,0,0] origin):
 *     (a) MH4 moved [43, 28] -> [40.5, 27] (Δ [-2.5, -1.0] mm), MH1..MH3 unchanged
 *     (b) J1 connector moved [25, 32, 1.6] -> [28.5, 32, 1.6] (Δ [+3.5, 0, 0] mm)
 *     (c) U1 height changed 7.5 -> 11.5 mm (Δ +4.0 mm -> world top Z=17.1 vs lid Z=16.0: -1.10 mm clash)
 *     (d) K1, K2, U2 unchanged
 * - `ref-board-v2.manifest.json`: matching Stage 1 manifest for Rev 2.
 * - `ref-board-v2-fit-pass.step` (Rev 2b, same [0,0,0] origin):
 *     U1 height 7.5 -> 8.2 mm (+0.7 mm -> +2.20 mm lid clearance >= 1.0 mm PASS).
 * - `ref-board-v2-origin-shifted.step` (Ambiguous origin control):
 *     Same Rev 2 geometry exported around board center [-25, -17.5, 0] instead of [0, 0, 0].
 * - `ref-board-v2-ambiguous-id.step` (Ambiguous component identity control):
 *     Same [0, 0, 0] origin with duplicate J1 occurrences and unresolved XCAF label `=>[0:1:1:9]`.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStepAssembly,
  transformBrep,
} from '../../../../barocss-cad/dist/index.js';

const dir = import.meta.dirname;
const TIMESTAMP = '2026-12-03T00:00:00';
const DEG = Math.PI / 180;
const IDENTITY = { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] };

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');

function rotZ(yawDeg) {
  const c = Math.cos(yawDeg * DEG);
  const s = Math.sin(yawDeg * DEG);
  return [
    Math.abs(c) < 1e-15 ? 0 : c,
    Math.abs(s) < 1e-15 ? 0 : -s,
    0,
    Math.abs(s) < 1e-15 ? 0 : s,
    Math.abs(c) < 1e-15 ? 0 : c,
    0,
    0,
    0,
    1,
  ];
}

function buildBoardBrep(holes, originShift = [0, 0, 0]) {
  const pts = [
    [0, 0],
    [50, 0],
    [50, 32],
    [47, 35],
    [0, 35],
  ];
  const features = [
    { id: 'outline', kind: 'sketch', profile: 'polygon', points: pts },
    { id: 'slab', kind: 'extrude', sketch: 'outline', height: 1.6 },
  ];
  let prev = 'slab';
  for (const h of holes) {
    features.push({
      id: `${h.id}_cut`,
      kind: 'hole',
      target: prev,
      center: h.center,
      radius: h.radius,
    });
    prev = `${h.id}_cut`;
  }
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
  let brep = part.outputs[part.outputs.length - 1].brep;
  if (originShift[0] !== 0 || originShift[1] !== 0 || originShift[2] !== 0) {
    brep = transformBrep(brep, { matrix: IDENTITY.matrix, offset: originShift });
  }
  if (!checkBrep(brep, { strict: true }).valid) throw new Error('Invalid board B-rep');
  return brep;
}

function buildCenteredBoxBrep(sx, sy, sz) {
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-sx / 2, -sy / 2], max: [sx / 2, sy / 2] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: sz },
    ],
  });
  const brep = part.outputs[0].brep;
  if (!checkBrep(brep, { strict: true }).valid) throw new Error('Invalid box B-rep');
  return brep;
}

function buildUsbCReceptacleBrep() {
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'body_sk', kind: 'sketch', profile: 'rectangle', min: [-4.5, -3.8], max: [4.5, 2.8] },
      { id: 'body', kind: 'extrude', sketch: 'body_sk', height: 3.2 },
      {
        id: 'shroud_sk',
        kind: 'sketch',
        profile: 'rectangle',
        min: [-4.2, 2.8],
        max: [4.2, 3.8],
        plane: { origin: [0, 0, 0.3], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      },
      { id: 'shroud', kind: 'extrude', sketch: 'shroud_sk', height: 2.6 },
      { id: 'usb', kind: 'union', target: 'body', tool: 'shroud' },
    ],
  });
  const brep = part.outputs[0].brep;
  if (!checkBrep(brep, { strict: true }).valid) throw new Error('Invalid USB-C B-rep');
  return brep;
}

const HOLES_V1 = [
  { id: 'MH1', center: [4, 4], radius: 1.6 },
  { id: 'MH2', center: [46, 4], radius: 1.6 },
  { id: 'MH3', center: [4, 31], radius: 1.6 },
  { id: 'MH4', center: [43, 28], radius: 1.6 },
];

const HOLES_V2 = [
  { id: 'MH1', center: [4, 4], radius: 1.6 },
  { id: 'MH2', center: [46, 4], radius: 1.6 },
  { id: 'MH3', center: [4, 31], radius: 1.6 },
  { id: 'MH4', center: [40.5, 27], radius: 1.6 },
];

const usbBrep = buildUsbCReceptacleBrep();
const keyBrep = buildCenteredBoxBrep(4.0, 2.0, 3.0);
const sensorBrep = buildCenteredBoxBrep(3.0, 3.0, 1.8);
const tallV2Brep = buildCenteredBoxBrep(8.0, 6.0, 11.5);
const tallV2bBrep = buildCenteredBoxBrep(8.0, 6.0, 8.2);

function buildBoardAssemblyStep({
  name,
  rootId,
  revision,
  holes,
  u1Brep,
  u1DefId,
  j1Pos = [28.5, 32, 1.6],
  originShift = [0, 0, 0],
  ambiguousIds = false,
}) {
  const boardBrep = buildBoardBrep(holes, originShift);
  const shift = ([x, y, z]) => [x + originShift[0], y + originShift[1], z + originShift[2]];

  const rootOccurrences = [
    { id: '1', name: '=>[0:1:1:1]', definitionId: 'RefBoard_PCB', placement: IDENTITY },
    { id: '2', name: 'J1', definitionId: 'FP_USB_C_Receptacle', placement: { matrix: rotZ(0), offset: shift(j1Pos) } },
    ...(ambiguousIds
      ? [{ id: '2b', name: 'J1', definitionId: 'FP_USB_C_Receptacle', placement: { matrix: rotZ(0), offset: shift([25, 32, 1.6]) } }]
      : []),
    { id: '3', name: 'U1', definitionId: 'FP_Tall_Module', placement: { matrix: rotZ(0), offset: shift([22, 16, 1.6]) } },
    { id: '4', name: 'K1', definitionId: 'FP_Key_Asym_4x2x3', placement: { matrix: rotZ(0), offset: shift([12, 8, 1.6]) } },
    { id: '5', name: 'K2', definitionId: 'FP_Key_Asym_4x2x3', placement: { matrix: rotZ(90), offset: shift([39, 24, 1.6]) } },
    ...(ambiguousIds
      ? [{ id: '6', name: '=>[0:1:1:9]', definitionId: '=>[0:1:1:9]', placement: { matrix: rotZ(0), offset: shift([14, 22, 1.6]) } }]
      : [{ id: '6', name: 'U2', definitionId: 'FP_Sensor_3x3x1p8', placement: { matrix: rotZ(0), offset: shift([14, 22, 1.6]) } }]),
  ];

  const definitions = [
    {
      id: rootId,
      name,
      revision,
      breps: [],
      occurrences: rootOccurrences,
    },
    {
      id: 'RefBoard_PCB',
      name: 'RefBoard_PCB',
      revision,
      breps: [boardBrep],
      occurrences: [],
    },
    {
      id: 'FP_USB_C_Receptacle',
      name: 'FP_USB_C_Receptacle',
      revision,
      breps: [],
      occurrences: [{ id: '1', name: '=>[0:1:1:2]', definitionId: 'USB_C_Receptacle', placement: IDENTITY }],
    },
    {
      id: 'USB_C_Receptacle',
      name: 'USB_C_Receptacle',
      revision: '1',
      breps: [usbBrep],
      occurrences: [],
    },
    {
      id: 'FP_Tall_Module',
      name: 'FP_Tall_Module',
      revision,
      breps: [],
      occurrences: [{ id: '1', name: '=>[0:1:1:3]', definitionId: u1DefId, placement: IDENTITY }],
    },
    {
      id: u1DefId,
      name: u1DefId,
      revision,
      breps: [u1Brep],
      occurrences: [],
    },
    {
      id: 'FP_Key_Asym_4x2x3',
      name: 'FP_Key_Asym_4x2x3',
      revision: '1',
      breps: [],
      occurrences: [{ id: '1', name: '=>[0:1:1:4]', definitionId: 'Key_Asym_4x2x3', placement: IDENTITY }],
    },
    {
      id: 'Key_Asym_4x2x3',
      name: 'Key_Asym_4x2x3',
      revision: '1',
      breps: [keyBrep],
      occurrences: [],
    },
    ...(ambiguousIds
      ? [
          {
            id: '=>[0:1:1:9]',
            name: '=>[0:1:1:9]',
            revision: '1',
            breps: [sensorBrep],
            occurrences: [],
          },
        ]
      : [
          {
            id: 'FP_Sensor_3x3x1p8',
            name: 'FP_Sensor_3x3x1p8',
            revision: '1',
            breps: [],
            occurrences: [{ id: '1', name: '=>[0:1:1:5]', definitionId: 'Sensor_3x3x1p8', placement: IDENTITY }],
          },
          {
            id: 'Sensor_3x3x1p8',
            name: 'Sensor_3x3x1p8',
            revision: '1',
            breps: [sensorBrep],
            occurrences: [],
          },
        ]),
  ];

  return exportStepAssembly(
    { schema: 'AP214', rootId, definitions },
    {
      name,
      description: ['KiCad electronic assembly', `BaroCSS synthetic revision specimen (${revision})`],
      timestamp: TIMESTAMP,
      validationProperties: true,
    },
  );
}

const v2BoardBrep = buildBoardBrep(HOLES_V2);
const v2BoardVol = brepMassProperties(v2BoardBrep, 1).volume;
const usbVol = brepMassProperties(usbBrep, 1).volume;
const tallV2Vol = brepMassProperties(tallV2Brep, 1).volume;
const keyVol = brepMassProperties(keyBrep, 1).volume;
const sensorVol = brepMassProperties(sensorBrep, 1).volume;

const v2Step = buildBoardAssemblyStep({
  name: 'ref-board-v2',
  rootId: 'barocss_kicad_ref_board_v2',
  revision: '2',
  holes: HOLES_V2,
  u1Brep: tallV2Brep,
  u1DefId: 'Tall_Module_8x6x11p5',
  j1Pos: [28.5, 32, 1.6],
});

const v2FitPassStep = buildBoardAssemblyStep({
  name: 'ref-board-v2-fit-pass',
  rootId: 'barocss_kicad_ref_board_v2b',
  revision: '2b',
  holes: HOLES_V1,
  u1Brep: tallV2bBrep,
  u1DefId: 'Tall_Module_8x6x8p2',
  j1Pos: [25, 32, 1.6],
});

const v2OriginShiftedStep = buildBoardAssemblyStep({
  name: 'ref-board-v2-origin-shifted',
  rootId: 'barocss_kicad_ref_board_v2_shifted',
  revision: '2',
  holes: HOLES_V2,
  u1Brep: tallV2Brep,
  u1DefId: 'Tall_Module_8x6x11p5',
  j1Pos: [28.5, 32, 1.6],
  originShift: [-25, -17.5, 0],
});

const v2AmbiguousIdStep = buildBoardAssemblyStep({
  name: 'ref-board-v2-ambiguous-id',
  rootId: 'barocss_kicad_ref_board_v2_ambiguous',
  revision: '2',
  holes: HOLES_V2,
  u1Brep: tallV2Brep,
  u1DefId: 'Tall_Module_8x6x11p5',
  j1Pos: [28.5, 32, 1.6],
  ambiguousIds: true,
});

const v2Manifest = {
  version: 1,
  specimen: {
    id: 'barocss-kicad-ref-board-v2',
    name: 'BaroCSS KiCad STEP Reference Board v2',
    description: 'Revision B specimen on identical [0,0,0] origin: MH4 moved (-2.5, -1.0) mm, J1 moved (+3.5, 0) mm, U1 height 7.5 -> 11.5 mm; MH1..MH3 and K1/K2/U2 unchanged.',
    kicadVersion: '10.0.8 (AP214 STEP profile)',
    exportSettings: {
      variant: 'default',
      origin: 'board-bottom-left (aux_axis_origin 100,85 -> STEP 0,0,0)',
      units: 'mm',
      dnpFilter: 'exclude-dnp',
      substModels: 'exact-step-only (--subst-models=false)',
      includeBoardBody: true,
      includeComponents: true,
    },
    provenance: {
      sourceLicense: 'MIT (clean-room synthetic BaroCSS B-rep fixtures, zero GPL/CC-BY-SA KiCad library assets)',
      syntheticModelsProvenance: [
        'RefBoard_PCB v2: BaroCSS CAD kernel 50x35x1.6 mm chamfered substrate with MH4 moved to (40.5, 27)',
        'USB_C_Receptacle: BaroCSS CAD kernel 9.0x7.6x3.2 mm moved to (28.5, 32, 1.6)',
        'Tall_Module_8x6x11p5: BaroCSS CAD kernel 8.0x6.0x11.5 mm prism (+4.0 mm taller)',
        'Key_Asym_4x2x3 & Sensor_3x3x1p8: unchanged from v1',
      ],
    },
  },
  board: {
    id: 'RefBoard_PCB',
    name: 'RefBoard_PCB',
    productId: 'RefBoard_PCB',
    thicknessMM: 1.6,
    boundsMM: { min: [0, 0, 0], max: [50, 35, 1.6] },
    expectedVolumeMM3: Number(v2BoardVol.toFixed(6)),
    toleranceMM: 0.02,
    mountingHoles: [
      { id: 'MH1', centerMM: [4, 4], diameterMM: 3.2, toleranceMM: 0.02 },
      { id: 'MH2', centerMM: [46, 4], diameterMM: 3.2, toleranceMM: 0.02 },
      { id: 'MH3', centerMM: [4, 31], diameterMM: 3.2, toleranceMM: 0.02 },
      { id: 'MH4', centerMM: [40.5, 27], diameterMM: 3.2, toleranceMM: 0.02 },
    ],
  },
  components: [
    {
      refdes: 'J1',
      role: 'usb-connector',
      productId: 'USB_C_Receptacle',
      side: 'top',
      populated: true,
      dnp: false,
      positionBoardMM: [28.5, 32, 1.6],
      yawDeg: 0,
      expectedSizeMM: [9.0, 7.6, 3.2],
      expectedWorldBoundsMM: { min: [24.0, 28.2, 1.6], max: [33.0, 35.8, 4.8] },
      expectedVolumeMM3: Number(usbVol.toFixed(6)),
      toleranceMM: 0.02,
    },
    {
      refdes: 'U1',
      role: 'tallest',
      productId: 'Tall_Module_8x6x11p5',
      side: 'top',
      populated: true,
      dnp: false,
      positionBoardMM: [22, 16, 1.6],
      yawDeg: 0,
      expectedSizeMM: [8.0, 6.0, 11.5],
      expectedWorldBoundsMM: { min: [18, 13, 1.6], max: [26, 19, 13.1] },
      expectedVolumeMM3: Number(tallV2Vol.toFixed(6)),
      toleranceMM: 0.02,
    },
    {
      refdes: 'K1',
      role: 'reused-pose-probe',
      productId: 'Key_Asym_4x2x3',
      side: 'top',
      populated: true,
      dnp: false,
      positionBoardMM: [12, 8, 1.6],
      yawDeg: 0,
      expectedSizeMM: [4.0, 2.0, 3.0],
      expectedWorldBoundsMM: { min: [10, 7, 1.6], max: [14, 9, 4.6] },
      expectedVolumeMM3: Number(keyVol.toFixed(6)),
      toleranceMM: 0.02,
    },
    {
      refdes: 'K2',
      role: 'reused-pose-probe',
      productId: 'Key_Asym_4x2x3',
      side: 'top',
      populated: true,
      dnp: false,
      positionBoardMM: [39, 24, 1.6],
      yawDeg: 90,
      expectedSizeMM: [2.0, 4.0, 3.0],
      expectedWorldBoundsMM: { min: [38, 22, 1.6], max: [40, 26, 4.6] },
      expectedVolumeMM3: Number(keyVol.toFixed(6)),
      toleranceMM: 0.02,
    },
    {
      refdes: 'U2',
      role: 'sensor',
      productId: 'Sensor_3x3x1p8',
      side: 'top',
      populated: true,
      dnp: false,
      positionBoardMM: [14, 22, 1.6],
      yawDeg: 0,
      expectedSizeMM: [3.0, 3.0, 1.8],
      expectedWorldBoundsMM: { min: [12.5, 20.5, 1.6], max: [15.5, 23.5, 3.4] },
      expectedVolumeMM3: Number(sensorVol.toFixed(6)),
      toleranceMM: 0.02,
    },
    {
      refdes: 'J2',
      role: 'dnp-control',
      side: 'top',
      populated: false,
      dnp: true,
      positionBoardMM: [34, 10, 1.6],
      yawDeg: 0,
    },
  ],
};

const outputs = {
  'ref-board-v2.step': v2Step,
  'ref-board-v2.manifest.json': JSON.stringify(v2Manifest, null, 2) + '\n',
  'ref-board-v2-fit-pass.step': v2FitPassStep,
  'ref-board-v2-origin-shifted.step': v2OriginShiftedStep,
  'ref-board-v2-ambiguous-id.step': v2AmbiguousIdStep,
};

const hashesSha256 = {};
const byteLengths = {};
for (const [fileName, text] of Object.entries(outputs)) {
  writeFileSync(join(dir, fileName), text, 'utf8');
  hashesSha256[fileName] = sha256(text);
  byteLengths[fileName] = Buffer.byteLength(text, 'utf8');
}

const provenance = {
  specimenId: 'barocss-pcb-revision-diff-v1',
  upstreamBoardSpecimen: 'barocss-kicad-ref-board-v1 (#757)',
  upstreamFitSpecimen: 'barocss-pcb-enclosure-fit-v1 (#758)',
  generatedAtTimestamp: TIMESTAMP,
  hashesSha256,
  byteLengths,
};

writeFileSync(join(dir, 'PROVENANCE.json'), JSON.stringify(provenance, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ status: 'GENERATED', byteLengths, hashesSha256 }, null, 2));
