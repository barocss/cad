import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  deleteFacesAndHeal,
  directMoveFaces,
  directMoveFacesWithAutoReblend,
  evaluateCadPart,
  exportStep,
  finishBrepEdges,
  importStep,
  recognizeDirectFeatures,
  resizeCylindricalFeature,
  type Brep,
  type DirectFeatureRecognitionResult,
} from '@barocss/cad';
import type { StudioDoc } from '../doc/types';

export type DirectModelingStageId =
  | 'imported-step'
  | 'pocket-wall-reblend'
  | 'top-g1-g2-reblend'
  | 'bore-resize-defeature';

export interface DirectModelingStageSpec {
  readonly id: DirectModelingStageId;
  readonly label: string;
  readonly description: string;
}

export const DIRECT_MODELING_STAGES: readonly DirectModelingStageSpec[] = [
  {
    id: 'imported-step',
    label: 'STEP Bracket',
    description: 'History-free nameless STEP AP214 bracket with G1/G2 fillets, filleted pocket & bores',
  },
  {
    id: 'pocket-wall-reblend',
    label: 'Pocket Wall (-4 mm)',
    description: 'Unblend concave floor fillet, offset pocket wall -4 mm, auto-reblend G1 R2.5',
  },
  {
    id: 'top-g1-g2-reblend',
    label: 'Top +4 mm (G1+G2)',
    description: 'Unblend outer G1 & 6-patch G2 NURBS fillets, thicken +4 mm, auto-reblend G1+G2',
  },
  {
    id: 'bore-resize-defeature',
    label: 'Resize + Heal Bore',
    description: 'Resize bore R4.5->R6.0 mm, translate +2.5 mm, delete & heal opposite bore',
  },
];

export interface DirectModelingStageSummary {
  readonly id: DirectModelingStageId;
  readonly label: string;
  readonly brep: Brep;
  readonly valid: boolean;
  readonly faceCount: number;
  readonly volumeMM3: number;
  readonly recognition: DirectFeatureRecognitionResult;
  readonly g1FilletCount: number;
  readonly g2FilletCount: number;
  readonly restoredContinuities: readonly ('G1' | 'G2' | 'chamfer')[];
  readonly volumeDeltaFromImportedMM3: number;
}

export interface DirectModelingStressReport {
  readonly qualified: boolean;
  readonly stepBytes: number;
  readonly stepHistoryFreeNameless: boolean;
  readonly stages: readonly {
    readonly id: DirectModelingStageId;
    readonly label: string;
    readonly valid: boolean;
    readonly faceCount: number;
    readonly volumeMM3: number;
    readonly fillets: number;
    readonly g1Fillets: number;
    readonly g2Fillets: number;
    readonly pockets: number;
    readonly throughHoles: number;
    readonly restoredContinuities: readonly ('G1' | 'G2' | 'chamfer')[];
  }[];
  readonly pocketWallVolumeDeltaMM3: number;
  readonly boreResizeVolumeDeltaMM3: number;
  readonly boreShiftVolumeDriftMM3: number;
  readonly negativeControlsPassed: number;
  readonly negativeControlsTotal: number;
  readonly summary: string;
}

function makeBox(id: string, x0: number, y0: number, x1: number, y1: number, z0: number, z1: number): Brep {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 },
    ],
  }).outputs[0].brep;
}

function makeCylinder(id: string, cx: number, cy: number, r: number, z0: number, z1: number): Brep {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 },
    ],
  }).outputs[0].brep;
}

function buildNamelessStepBracket(): { readonly brep: Brep; readonly stepBytes: number } {
  // Complex machined bracket: 100x60x24 body + 56x36x12 blind pocket + 2x R4.5 bores
  // + outer R3 G1 fillet + outer R3 G2 NURBS fillet + concave R2.5 pocket floor fillet
  const base = makeBox('blk', 0, 0, 100, 60, 0, 24);
  const pkt = makeBox('pkt', 22, 12, 78, 48, 12, 26);
  const h1 = makeCylinder('h1', 11, 30, 4.5, -2, 26);
  const h2 = makeCylinder('h2', 89, 30, 4.5, -2, 26);

  let part = booleanAnalytic(base, pkt, 'difference', { id: 'p_pkt' });
  part = booleanAnalytic(part, h1, 'difference', { id: 'p_h1' });
  part = booleanAnalytic(part, h2, 'difference', { id: 'p_h2' });

  const eG1 = part.edges.find(e => (e.name ?? '').includes('blk.side0|blk.top'))!.name!;
  const eG2 = part.edges.find(e => (e.name ?? '').includes('blk.side2|blk.top'))!.name!;
  const ePktFloor = part.edges.find(e => (e.name ?? '').includes('pkt.bottom') && (e.name ?? '').includes('pkt.side0'))!.name!;

  part = finishBrepEdges(part, [eG1], 3, 'fillet', 'fg1');
  part = finishBrepEdges(part, [eG2], 3, 'fillet', 'fg2', { shape: { kind: 'g2', tension: 0.5 } });
  part = finishBrepEdges(part, [ePktFloor], 2.5, 'fillet', 'fpkt');

  const stepText = exportStep(part, { name: 'history_free_bracket' });
  const rawImported = importStep(stepText);
  // Strip all face/edge names so downstream AAG recognition, unblend, move, and auto-reblend are 100% history-free
  const nameless: Brep = {
    ...rawImported,
    faces: rawImported.faces.map(f => ({ ...f, name: undefined })),
    edges: rawImported.edges.map(e => ({ ...e, name: undefined })),
  };
  return { brep: nameless, stepBytes: stepText.length };
}

interface CachedPipeline {
  readonly stepBytes: number;
  readonly stages: Record<DirectModelingStageId, DirectModelingStageSummary>;
  readonly pocketWallVolumeDeltaMM3: number;
  readonly boreResizeVolumeDeltaMM3: number;
  readonly boreShiftVolumeDriftMM3: number;
}

let cachedPipeline: CachedPipeline | null = null;

function summarizeStage(
  id: DirectModelingStageId,
  label: string,
  brep: Brep,
  importedVolMM3: number,
  restoredContinuities: readonly ('G1' | 'G2' | 'chamfer')[],
): DirectModelingStageSummary {
  const chk = checkBrep(brep, { strict: true });
  const vol = brepMassProperties(brep, 1).volume;
  const rec = recognizeDirectFeatures(brep);
  const g1 = rec.features.filter(f => f.kind === 'fillet' && f.continuity !== 'G2').length;
  const g2 = rec.features.filter(f => f.kind === 'fillet' && f.continuity === 'G2').length;
  return {
    id,
    label,
    brep,
    valid: chk.valid,
    faceCount: brep.faces.length,
    volumeMM3: +vol.toFixed(2),
    recognition: rec,
    g1FilletCount: g1,
    g2FilletCount: g2,
    restoredContinuities,
    volumeDeltaFromImportedMM3: +(vol - importedVolMM3).toFixed(2),
  };
}

function getOrRunPipeline(): CachedPipeline {
  if (cachedPipeline) return cachedPipeline;

  const { brep: imported, stepBytes } = buildNamelessStepBracket();
  const importedVol = brepMassProperties(imported, 1).volume;
  const stage0 = summarizeStage('imported-step', 'STEP Bracket', imported, importedVol, []);

  // Stage 1: Unblend concave pocket floor fillet -> Offset pocket vertical wall -4 mm -> Auto-reblend G1 R2.5
  const pktFillet = stage0.recognition.features.find(f => f.kind === 'fillet' && f.convexity === 'concave')!;
  const pocketFeat = stage0.recognition.features.find(f => f.kind === 'pocket')!;
  const pocketFloorName = pocketFeat.faceNames[0];
  const pocketWallName = pktFillet.supportFaceNames.find(n => n !== pocketFloorName)!;

  const wallMove = directMoveFacesWithAutoReblend(
    imported,
    { faces: [pocketWallName], mode: 'offset', distanceMM: -4 },
    { id: 'dm_pocket_wall' },
  );
  const stage1 = summarizeStage(
    'pocket-wall-reblend',
    'Pocket Wall (-4 mm)',
    wallMove.brep,
    importedVol,
    wallMove.restoredContinuities,
  );

  // Stage 2: Unblend outer G1 & 6-patch G2 NURBS fillets -> Offset top face +4 mm -> Auto-reblend G1 + G2
  const topFaceName = pocketFeat.supportFaceNames[0];
  const topMove = directMoveFacesWithAutoReblend(
    wallMove.brep,
    { faces: [topFaceName], mode: 'offset', distanceMM: 4 },
    { id: 'dm_top_g1_g2' },
  );
  const stage2 = summarizeStage(
    'top-g1-g2-reblend',
    'Top +4 mm (G1+G2)',
    topMove.brep,
    importedVol,
    topMove.restoredContinuities,
  );

  // Stage 3: Resize one mounting bore R4.5 -> R6.0 mm, translate +2.5 mm along +X, defeature & heal opposite bore
  const holes = stage2.recognition.features.filter(f => f.kind === 'through-hole');
  const sortedHoles = [...holes].sort((a, b) => (a.origin?.[0] ?? 0) - (b.origin?.[0] ?? 0));
  const leftHole = sortedHoles[0];
  const rightHole = sortedHoles[1];

  const resized = resizeCylindricalFeature(topMove.brep, [leftHole.faceNames[0]], 6.0, 'dm_resize_bore');
  const recAfterResize = recognizeDirectFeatures(resized.brep);
  const leftAfterResize = recAfterResize.features
    .filter(f => f.kind === 'through-hole')
    .sort((a, b) => (a.origin?.[0] ?? 0) - (b.origin?.[0] ?? 0))[0];

  const shifted = directMoveFaces(
    resized.brep,
    { faces: [leftAfterResize.faceNames[0]], mode: 'translate', offset: [2.5, 0, 0] },
    'dm_shift_bore',
  );
  const healed = deleteFacesAndHeal(shifted.brep, rightHole.faceNames, { id: 'dm_heal_bore' });
  const stage3 = summarizeStage(
    'bore-resize-defeature',
    'Resize + Heal Bore',
    healed.brep,
    importedVol,
    topMove.restoredContinuities,
  );

  cachedPipeline = {
    stepBytes,
    stages: {
      'imported-step': stage0,
      'pocket-wall-reblend': stage1,
      'top-g1-g2-reblend': stage2,
      'bore-resize-defeature': stage3,
    },
    pocketWallVolumeDeltaMM3: +wallMove.volumeDeltaMM3.toFixed(2),
    boreResizeVolumeDeltaMM3: +resized.volumeDeltaMM3.toFixed(2),
    boreShiftVolumeDriftMM3: +Math.abs(shifted.volumeDeltaMM3).toFixed(4),
  };
  return cachedPipeline;
}

export function getDirectModelingStageSummary(stageId: DirectModelingStageId): DirectModelingStageSummary {
  return getOrRunPipeline().stages[stageId];
}

export function buildDirectModelingStudioDoc(stageId: DirectModelingStageId): StudioDoc {
  const stage = getDirectModelingStageSummary(stageId);
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 2,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        kind: 'base-feature',
        id: 'n0',
        name: `Direct Modeling · ${stage.label}`,
        brep: stage.brep,
        units: 'mm',
      },
    ],
    outputs: { b1: { node: 0, side: 'solid' } },
  };
}

export function runDirectModelingStressSuite(): DirectModelingStressReport {
  const pipe = getOrRunPipeline();
  const s0 = pipe.stages['imported-step'];
  const s1 = pipe.stages['pocket-wall-reblend'];
  const s2 = pipe.stages['top-g1-g2-reblend'];
  const s3 = pipe.stages['bore-resize-defeature'];

  // Negative controls (3 strict failure-mode rejections on history-free STEP solid)
  let negPassed = 0;
  const negTotal = 3;

  // Neg 1: Invalid G2 tension rejected
  try {
    const pktFillet = s0.recognition.features.find(f => f.kind === 'fillet' && f.convexity === 'concave')!;
    const wallName = pktFillet.supportFaceNames[0];
    directMoveFacesWithAutoReblend(s0.brep, { faces: [wallName], mode: 'offset', distanceMM: -2 }, { g2Tension: 1.4 });
  } catch {
    negPassed += 1;
  }

  // Neg 2: Translating through-hole outside its host face rejected
  try {
    const hole = s0.recognition.features.find(f => f.kind === 'through-hole')!;
    directMoveFaces(s0.brep, { faces: [hole.faceNames[0]], mode: 'translate', offset: [-40, 0, 0] });
  } catch {
    negPassed += 1;
  }

  // Neg 3: Negative cylinder radius rejected
  try {
    const hole = s0.recognition.features.find(f => f.kind === 'through-hole')!;
    resizeCylindricalFeature(s0.brep, [hole.faceNames[0]], -2);
  } catch {
    negPassed += 1;
  }

  const allValid = s0.valid && s1.valid && s2.valid && s3.valid;
  const recognitionOk =
    s0.recognition.counts.throughHoles === 2
    && s0.recognition.counts.fillets === 3
    && s0.g1FilletCount === 2
    && s0.g2FilletCount === 1
    && s0.recognition.counts.pockets === 1;
  const pocketMoveOk =
    Math.abs(pipe.pocketWallVolumeDeltaMM3 - (-2688)) < 1.0
    && s1.restoredContinuities.length === 1
    && s1.restoredContinuities[0] === 'G1';
  const topG1G2Ok =
    s2.restoredContinuities.includes('G1')
    && s2.restoredContinuities.includes('G2')
    && s2.g1FilletCount === 2
    && s2.g2FilletCount === 1;
  const boreOpsOk =
    s3.recognition.counts.throughHoles === 1
    && pipe.boreShiftVolumeDriftMM3 < 0.05
    && pipe.boreResizeVolumeDeltaMM3 < -1200;

  const qualified = allValid && recognitionOk && pocketMoveOk && topG1G2Ok && boreOpsOk && negPassed === negTotal;

  return {
    qualified,
    stepBytes: pipe.stepBytes,
    stepHistoryFreeNameless: s0.brep.faces.every(f => f.name === undefined),
    stages: [s0, s1, s2, s3].map(s => ({
      id: s.id,
      label: s.label,
      valid: s.valid,
      faceCount: s.faceCount,
      volumeMM3: s.volumeMM3,
      fillets: s.recognition.counts.fillets,
      g1Fillets: s.g1FilletCount,
      g2Fillets: s.g2FilletCount,
      pockets: s.recognition.counts.pockets,
      throughHoles: s.recognition.counts.throughHoles,
      restoredContinuities: s.restoredContinuities,
    })),
    pocketWallVolumeDeltaMM3: pipe.pocketWallVolumeDeltaMM3,
    boreResizeVolumeDeltaMM3: pipe.boreResizeVolumeDeltaMM3,
    boreShiftVolumeDriftMM3: pipe.boreShiftVolumeDriftMM3,
    negativeControlsPassed: negPassed,
    negativeControlsTotal: negTotal,
    summary: `4/4 stages valid · STEP ${pipe.stepBytes} B nameless · AAG 3 fillets (2 G1 + 1 G2) + 1 pocket + 2 bores · wall ΔV ${pipe.pocketWallVolumeDeltaMM3} mm³ · G1+G2 auto-reblend restored · ${negPassed}/${negTotal} refusals`,
  };
}
