#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Clean-room generator for the BaroCSS KiCad STEP reference specimen (`barocss-kicad-ref-board-v1`)
 * and its missing-model control (`ref-board-v1-missing-model.step`).
 *
 * All 3D models are 100% synthetic BaroCSS MIT B-rep solids (zero GPL or CC-BY-SA KiCad library assets).
 * Run after `pnpm --filter @barocss/cad build:library` (or `node scripts/tool.mjs build:fast` in packages/barocss-cad).
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStepAssembly,
} from '../../../../barocss-cad/dist/index.js';

const dir = import.meta.dirname;
const TIMESTAMP = '2026-12-01T00:00:00';
const DEG = Math.PI / 180;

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

function buildBoardBrep() {
  // 50 x 35 x 1.6 mm FR4 substrate with 3x3 mm top-right chamfer (47,35)-(50,32) and 4 asymmetric Ø3.2 mm holes.
  const pts = [
    [0, 0],
    [50, 0],
    [50, 32],
    [47, 35],
    [0, 35],
  ];
  const holes = [
    { id: 'MH1', center: [4, 4], radius: 1.6 },
    { id: 'MH2', center: [46, 4], radius: 1.6 },
    { id: 'MH3', center: [4, 31], radius: 1.6 },
    { id: 'MH4', center: [43, 28], radius: 1.6 },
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
  const brep = part.outputs[part.outputs.length - 1].brep;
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
  // Stepped top-mount USB-C receptacle (9.0 x 7.6 x 3.2 mm overall, bottom-center origin):
  // main shield: X [-4.5, 4.5], Y [-3.8, 2.8], Z [0, 3.2] (volume = 9.0 * 6.6 * 3.2 = 190.08 mm^3)
  // front shroud: X [-4.2, 4.2], Y [2.8, 3.8], Z [0.3, 2.9] (volume = 8.4 * 1.0 * 2.6 = 21.84 mm^3)
  // total exact volume = 211.92 mm^3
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

const boardBrep = buildBoardBrep();
const usbBrep = buildUsbCReceptacleBrep();
const tallBrep = buildCenteredBoxBrep(8.0, 6.0, 7.5);
const keyBrep = buildCenteredBoxBrep(4.0, 2.0, 3.0);
const sensorBrep = buildCenteredBoxBrep(3.0, 3.0, 1.8);

const boardVol = brepMassProperties(boardBrep, 1).volume;
const usbVol = brepMassProperties(usbBrep, 1).volume;
const tallVol = brepMassProperties(tallBrep, 1).volume;
const keyVol = brepMassProperties(keyBrep, 1).volume;
const sensorVol = brepMassProperties(sensorBrep, 1).volume;

const IDENTITY = { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] };

function buildAssemblyStep({ includeU2 }) {
  const rootOccurrences = [
    // Mirrors OpenCASCADE / KiCad XCAF unnamed occurrence path for the PCB substrate itself:
    { id: '1', name: '=>[0:1:1:1]', definitionId: 'RefBoard_PCB', placement: IDENTITY },
    { id: '2', name: 'J1', definitionId: 'FP_USB_C_Receptacle', placement: { matrix: rotZ(0), offset: [25, 32, 1.6] } },
    { id: '3', name: 'U1', definitionId: 'FP_Tall_Module', placement: { matrix: rotZ(0), offset: [22, 16, 1.6] } },
    { id: '4', name: 'K1', definitionId: 'FP_Key_Asym_4x2x3', placement: { matrix: rotZ(0), offset: [12, 8, 1.6] } },
    { id: '5', name: 'K2', definitionId: 'FP_Key_Asym_4x2x3', placement: { matrix: rotZ(90), offset: [39, 24, 1.6] } },
    ...(includeU2
      ? [{ id: '6', name: 'U2', definitionId: 'FP_Sensor_3x3x1p8', placement: { matrix: rotZ(0), offset: [14, 22, 1.6] } }]
      : []),
  ];

  const definitions = [
    {
      id: 'barocss_kicad_ref_board_v1',
      name: 'barocss-kicad-ref-board-v1',
      revision: '1',
      breps: [],
      occurrences: rootOccurrences,
    },
    {
      id: 'RefBoard_PCB',
      name: 'RefBoard_PCB',
      revision: '1',
      breps: [boardBrep],
      occurrences: [],
    },
    {
      id: 'FP_USB_C_Receptacle',
      name: 'FP_USB_C_Receptacle',
      revision: '1',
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
      revision: '1',
      breps: [],
      occurrences: [{ id: '1', name: '=>[0:1:1:3]', definitionId: 'Tall_Module_8x6x7p5', placement: IDENTITY }],
    },
    {
      id: 'Tall_Module_8x6x7p5',
      name: 'Tall_Module_8x6x7p5',
      revision: '1',
      breps: [tallBrep],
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
    ...(includeU2
      ? [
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
        ]
      : []),
  ];

  return exportStepAssembly(
    {
      schema: 'AP214',
      rootId: 'barocss_kicad_ref_board_v1',
      definitions,
    },
    {
      name: includeU2 ? 'ref-board-v1' : 'ref-board-v1-missing-model',
      description: ['KiCad electronic assembly', 'BaroCSS synthetic reference specimen v1'],
      timestamp: TIMESTAMP,
      validationProperties: true,
    },
  );
}

// Clean-room KiCad 10 S-expression source matching the STEP origin (aux_axis_origin = (100, 85), board XY [0..50] x [0..35]).
// KiCad page Y points down: y_kicad = 85 - y_board.
const toKicadXY = (bx, by) => [100 + bx, 85 - by];
const edgePts = [
  [0, 0],
  [50, 0],
  [50, 32],
  [47, 35],
  [0, 35],
];
const edgeLines = edgePts
  .map((p, idx) => {
    const q = edgePts[(idx + 1) % edgePts.length];
    const [x1, y1] = toKicadXY(p[0], p[1]);
    const [x2, y2] = toKicadXY(q[0], q[1]);
    return `  (gr_line (start ${x1} ${y1}) (end ${x2} ${y2}) (layer "Edge.Cuts") (width 0.1))`;
  })
  .join('\n');

const holeFps = [
  ['MH1', 4, 4],
  ['MH2', 46, 4],
  ['MH3', 4, 31],
  ['MH4', 43, 28],
]
  .map(([ref, bx, by]) => {
    const [kx, ky] = toKicadXY(bx, by);
    return `  (footprint "BaroCSS_Synthetic:MountingHole_3.2mm_M3" (layer "F.Cu") (at ${kx} ${ky})
    (property "Reference" "${ref}")
    (property "Value" "MountingHole_3.2mm")
    (attr board_only exclude_from_pos_files exclude_from_bom)
    (pad "" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )`;
  })
  .join('\n');

const compFp = ({ ref, val, fp, bx, by, yaw = 0, dnp = false, model = '' }) => {
  const [kx, ky] = toKicadXY(bx, by);
  const attr = dnp ? 'smd dnp' : 'smd';
  const modelLine = model ? `\n    (model "${model}" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))` : '';
  return `  (footprint "${fp}" (layer "F.Cu") (at ${kx} ${ky}${yaw ? ` ${yaw}` : ''})
    (property "Reference" "${ref}")
    (property "Value" "${val}")
    (attr ${attr})${modelLine}
  )`;
};

const kicadPcbSource = `(kicad_pcb (version 20241229) (generator "pcbnew") (generator_version "10.0")
  (general (thickness 1.6))
  (paper "A4")
  (title_block
    (title "BaroCSS KiCad STEP Reference Specimen v1")
    (rev "1")
    (comment 1 "Clean-room synthetic MIT specimen for KiCad STEP import verification (#757)")
  )
  (layers
    (0 "F.Cu" signal)
    (31 "B.Cu" signal)
    (44 "Edge.Cuts" user)
  )
  (setup
    (stackup
      (layer "F.Cu" (type "copper") (thickness 0.035))
      (layer "dielectric 1" (type "core") (thickness 1.53) (material "FR4"))
      (layer "B.Cu" (type "copper") (thickness 0.035))
    )
    (pcbplotparams (aux_axis_origin 100 85))
    (grid_origin 100 85)
  )
${edgeLines}
${holeFps}
${compFp({ ref: 'J1', val: 'USB_C_Receptacle', fp: 'BaroCSS_Synthetic:USB_C_Receptacle', bx: 25, by: 32, yaw: 0, model: 'models/USB_C_Receptacle.step' })}
${compFp({ ref: 'U1', val: 'Tall_Module_8x6x7p5', fp: 'BaroCSS_Synthetic:Tall_Module_8x6x7p5', bx: 22, by: 16, yaw: 0, model: 'models/Tall_Module_8x6x7p5.step' })}
${compFp({ ref: 'K1', val: 'Key_Asym_4x2x3', fp: 'BaroCSS_Synthetic:Key_Asym_4x2x3', bx: 12, by: 8, yaw: 0, model: 'models/Key_Asym_4x2x3.step' })}
${compFp({ ref: 'K2', val: 'Key_Asym_4x2x3', fp: 'BaroCSS_Synthetic:Key_Asym_4x2x3', bx: 39, by: 24, yaw: 90, model: 'models/Key_Asym_4x2x3.step' })}
${compFp({ ref: 'U2', val: 'Sensor_3x3x1p8', fp: 'BaroCSS_Synthetic:Sensor_3x3x1p8', bx: 14, by: 22, yaw: 0, model: 'models/Sensor_3x3x1p8.step' })}
${compFp({ ref: 'J2', val: 'Optional_Header_DNP', fp: 'BaroCSS_Synthetic:Header_1x04_DNP', bx: 34, by: 10, yaw: 0, dnp: true, model: 'models/Header_DNP.step' })}
)
`;

const nominalStep = buildAssemblyStep({ includeU2: true });
const missingModelStep = buildAssemblyStep({ includeU2: false });

const manifest = {
  version: 1,
  specimen: {
    id: 'barocss-kicad-ref-board-v1',
    name: 'BaroCSS KiCad STEP Reference Board v1',
    description: 'Synthetic KiCad-compatible reference PCB with asymmetric mounting holes, top-side USB-C connector, tallest module, shared 4x2x3 mm reused model at yaw 0° and 90°, populated missing-model control target (U2), and DNP control (J2).',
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
        'RefBoard_PCB: BaroCSS CAD kernel polygon 50x35 mm + 3x3 mm chamfer + 4x Ø3.2 mm M3 holes, extrude Z 0..1.6 mm',
        'USB_C_Receptacle: BaroCSS CAD kernel union of 9.0x6.6x3.2 mm shield + 8.4x1.0x2.6 mm shroud, bottom-center origin',
        'Tall_Module_8x6x7p5: BaroCSS CAD kernel 8.0x6.0x7.5 mm prism, bottom-center origin',
        'Key_Asym_4x2x3: BaroCSS CAD kernel 4.0x2.0x3.0 mm prism (24 mm³), bottom-center origin, shared across K1 (yaw 0°) & K2 (yaw 90°)',
        'Sensor_3x3x1p8: BaroCSS CAD kernel 3.0x3.0x1.8 mm prism (16.2 mm³), bottom-center origin (omitted in missing-model control)',
      ],
      inputSpecSha256: sha256(kicadPcbSource),
    },
  },
  board: {
    id: 'RefBoard_PCB',
    name: 'RefBoard_PCB',
    productId: 'RefBoard_PCB',
    thicknessMM: 1.6,
    boundsMM: {
      min: [0, 0, 0],
      max: [50, 35, 1.6],
    },
    expectedVolumeMM3: Number(boardVol.toFixed(6)),
    toleranceMM: 0.02,
    mountingHoles: [
      { id: 'MH1', centerMM: [4, 4], diameterMM: 3.2, toleranceMM: 0.02 },
      { id: 'MH2', centerMM: [46, 4], diameterMM: 3.2, toleranceMM: 0.02 },
      { id: 'MH3', centerMM: [4, 31], diameterMM: 3.2, toleranceMM: 0.02 },
      { id: 'MH4', centerMM: [43, 28], diameterMM: 3.2, toleranceMM: 0.02 },
    ],
  },
  components: [
    {
      refdes: 'J1',
      role: 'usb-connector',
      productId: 'USB_C_Receptacle',
      modelProvenance: 'BaroCSS synthetic USB_C_Receptacle (9.0x7.6x3.2 mm)',
      side: 'top',
      populated: true,
      dnp: false,
      positionBoardMM: [25, 32, 1.6],
      yawDeg: 0,
      expectedSizeMM: [9.0, 7.6, 3.2],
      expectedWorldBoundsMM: { min: [20.5, 28.2, 1.6], max: [29.5, 35.8, 4.8] },
      expectedVolumeMM3: Number(usbVol.toFixed(6)),
      toleranceMM: 0.02,
    },
    {
      refdes: 'U1',
      role: 'tallest',
      productId: 'Tall_Module_8x6x7p5',
      modelProvenance: 'BaroCSS synthetic Tall_Module_8x6x7p5 (8.0x6.0x7.5 mm)',
      side: 'top',
      populated: true,
      dnp: false,
      positionBoardMM: [22, 16, 1.6],
      yawDeg: 0,
      expectedSizeMM: [8.0, 6.0, 7.5],
      expectedWorldBoundsMM: { min: [18, 13, 1.6], max: [26, 19, 9.1] },
      expectedVolumeMM3: Number(tallVol.toFixed(6)),
      toleranceMM: 0.02,
    },
    {
      refdes: 'K1',
      role: 'reused-pose-probe',
      productId: 'Key_Asym_4x2x3',
      modelProvenance: 'BaroCSS synthetic Key_Asym_4x2x3 (4.0x2.0x3.0 mm, 24 mm³, shared definition)',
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
      modelProvenance: 'BaroCSS synthetic Key_Asym_4x2x3 (4.0x2.0x3.0 mm, 24 mm³, shared definition)',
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
      role: 'missing-model-control-target',
      productId: 'Sensor_3x3x1p8',
      modelProvenance: 'BaroCSS synthetic Sensor_3x3x1p8 (3.0x3.0x1.8 mm, 16.2 mm³)',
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
      modelProvenance: 'Intentionally unpopulated (DNP) — excluded by KiCad DNP filter',
      side: 'top',
      populated: false,
      dnp: true,
      positionBoardMM: [34, 10, 1.6],
      yawDeg: 0,
    },
  ],
};

const manifestText = JSON.stringify(manifest, null, 2) + '\n';

writeFileSync(join(dir, 'ref-board-v1.kicad_pcb'), kicadPcbSource, 'utf8');
writeFileSync(join(dir, 'ref-board-v1.step'), nominalStep, 'utf8');
writeFileSync(join(dir, 'ref-board-v1-missing-model.step'), missingModelStep, 'utf8');
writeFileSync(join(dir, 'ref-board-v1.manifest.json'), manifestText, 'utf8');

const provenance = {
  specimenId: 'barocss-kicad-ref-board-v1',
  generatedAtTimestamp: TIMESTAMP,
  kicadTargetProfile: {
    version: '10.0.8',
    exporter: 'pcbnew / kicad-cli pcb export step (AP214)',
    variant: 'default',
    origin: 'board-bottom-left (100, 85 mm in KiCad page coords -> 0, 0, 0 mm in STEP)',
    units: 'mm',
    dnpFilter: 'exclude-dnp',
    substModels: 'exact-step-only (--subst-models=false)',
  },
  hashesSha256: {
    'ref-board-v1.kicad_pcb': sha256(kicadPcbSource),
    'ref-board-v1.step': sha256(nominalStep),
    'ref-board-v1-missing-model.step': sha256(missingModelStep),
    'ref-board-v1.manifest.json': sha256(manifestText),
  },
  byteLengths: {
    'ref-board-v1.kicad_pcb': Buffer.byteLength(kicadPcbSource, 'utf8'),
    'ref-board-v1.step': Buffer.byteLength(nominalStep, 'utf8'),
    'ref-board-v1-missing-model.step': Buffer.byteLength(missingModelStep, 'utf8'),
    'ref-board-v1.manifest.json': Buffer.byteLength(manifestText, 'utf8'),
  },
  externalDiagnosticReference: {
    note: 'External diagnostic only (not bundled in repo; see #757 comment 2)',
    file: 'Flatbox-rev6-pcb.step',
    repo: 'https://github.com/jfedor2/flatbox/blob/c940638f17e41e4c450fd5f375bf3487612c18f3/hardware-rev6/extras/Flatbox-rev6-pcb.step',
    gitBlobSha1: '9b5f8dca896d89b1373f3780123401c84e928523',
    byteLength: 659172,
  },
};

writeFileSync(join(dir, 'PROVENANCE.json'), JSON.stringify(provenance, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ status: 'GENERATED', hashesSha256: provenance.hashesSha256, byteLengths: provenance.byteLengths }, null, 2));
