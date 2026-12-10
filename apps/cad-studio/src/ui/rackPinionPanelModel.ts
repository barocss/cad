import {
  checkSpurGearRack,
  spurRackDimensions,
  type SpurRackPairCheck,
  type SpurRackReport,
} from '@barocss/cad-parts';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';

export type RackPinionPresetId =
  | 'cnc-gantry-m2'
  | 'automation-slide-m1-5'
  | 'heavy-press-m3';

export interface RackPinionSpecInput {
  readonly moduleMM: number;
  readonly pinionTeeth: number;
  readonly rackTeeth: number;
  readonly faceWidthMM: number;
  readonly rackHeightMM: number;
  readonly pinionBoreMM: number;
  readonly thicknessReductionMM: number;
  readonly rootFilletRatio: number;
}

export interface RackPinionPreset {
  readonly id: RackPinionPresetId;
  readonly label: string;
  readonly input: RackPinionSpecInput;
}

export const RACK_PINION_PRESETS: readonly RackPinionPreset[] = [
  {
    id: 'cnc-gantry-m2',
    label: 'CNC Router Gantry Axis (m=2 · z=20 · 14T Rack)',
    input: {
      moduleMM: 2,
      pinionTeeth: 20,
      rackTeeth: 14,
      faceWidthMM: 16,
      rackHeightMM: 14,
      pinionBoreMM: 12,
      thicknessReductionMM: 0.04,
      rootFilletRatio: 0.38,
    },
  },
  {
    id: 'automation-slide-m1-5',
    label: 'Linear Actuator Slide (m=1.5 · z=18 · 16T Rack)',
    input: {
      moduleMM: 1.5,
      pinionTeeth: 18,
      rackTeeth: 16,
      faceWidthMM: 12,
      rackHeightMM: 11,
      pinionBoreMM: 8,
      thicknessReductionMM: 0.03,
      rootFilletRatio: 0.38,
    },
  },
  {
    id: 'heavy-press-m3',
    label: 'Arbor Press / Heavy Linear Stage (m=3 · z=22 · 12T Rack)',
    input: {
      moduleMM: 3,
      pinionTeeth: 22,
      rackTeeth: 12,
      faceWidthMM: 24,
      rackHeightMM: 20,
      pinionBoreMM: 18,
      thicknessReductionMM: 0.06,
      rootFilletRatio: 0.38,
    },
  },
];

export interface RackPinionEval {
  readonly rackReport: SpurRackReport;
  readonly pairCheck: SpurRackPairCheck;
  readonly pinionPitchDiameterMM: number;
  readonly travelPerRevMM: number;
  readonly rootFilletRadiusMM: number;
  readonly meshValid: boolean;
}

export function getRackPinionPreset(id: RackPinionPresetId): RackPinionPreset {
  return RACK_PINION_PRESETS.find(p => p.id === id) ?? RACK_PINION_PRESETS[0];
}

export function evaluateRackPinionPanel(input: RackPinionSpecInput): RackPinionEval {
  const m = Math.max(0.5, Math.min(10, input.moduleMM));
  const zPinion = Math.max(12, Math.min(100, Math.round(input.pinionTeeth)));
  const zRack = Math.max(4, Math.min(40, Math.round(input.rackTeeth)));
  const faceW = Math.max(4, Math.min(80, input.faceWidthMM));
  const minHeight = Math.ceil(2.35 * m);
  const rackH = Math.max(minHeight, input.rackHeightMM);
  const red = Math.max(0, Math.min(0.15 * m, input.thicknessReductionMM));
  const filletR = Math.max(0.1 * m, Math.min(0.42 * m, input.rootFilletRatio * m));

  const rackSpec = {
    module: m,
    teeth: zRack,
    faceWidth: faceW,
    height: rackH,
    toothThicknessReduction: red,
    rootPolicy: 'filleted' as const,
    rootFilletRadius: filletR,
  };
  const gearSpec = {
    module: m,
    teeth: zPinion,
    faceWidth: faceW,
    toothThicknessReduction: red,
    rootPolicy: 'generated' as const,
  };

  const rackReport = spurRackDimensions(rackSpec);
  const pairCheck = checkSpurGearRack(gearSpec, rackSpec, { samples: 48 });
  const pinionPitchDiameterMM = m * zPinion;
  const travelPerRevMM = Math.PI * pinionPitchDiameterMM;
  const meshValid =
    !pairCheck.sweep.interference &&
    pairCheck.usableContactRatio >= 1.1 &&
    pairCheck.tipClearances[0] > 0 &&
    pairCheck.tipClearances[1] > 0;

  return {
    rackReport,
    pairCheck,
    pinionPitchDiameterMM,
    travelPerRevMM,
    rootFilletRadiusMM: filletR,
    meshValid,
  };
}

/**
 * Builds a live 2-body 3D meshing StudioDoc containing the involute pinion (`spur-gear@1`)
 * and automatically meshed filleted spur rack (`spur-rack@1`).
 */
export function buildRackPinionStudioDoc(input: RackPinionSpecInput): StudioDoc {
  const m = Math.max(0.5, Math.min(10, input.moduleMM));
  const zPinion = Math.max(12, Math.min(100, Math.round(input.pinionTeeth)));
  const zRack = Math.max(4, Math.min(40, Math.round(input.rackTeeth)));
  const faceW = Math.max(4, Math.min(80, input.faceWidthMM));
  const rackH = Math.max(Math.ceil(2.35 * m), input.rackHeightMM);
  const red = Math.max(0, Math.min(0.15 * m, input.thicknessReductionMM));
  const maxBore = Math.max(2, Math.floor((m * (zPinion - 4)) * 0.7));
  const bore = Math.max(2, Math.min(maxBore, input.pinionBoreMM));
  const filletR = Number(Math.max(0.1 * m, Math.min(0.42 * m, input.rootFilletRatio * m)).toFixed(3));

  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'gear',
    module: m,
    teeth: zPinion,
    faceWidth: faceW,
    bore,
    thicknessReduction: red,
    center: [0, 0],
    generator: 'spur-gear@1',
  });
  doc = withNode(doc, {
    kind: 'rack',
    module: m,
    teeth: zRack,
    faceWidth: faceW,
    height: rackH,
    thicknessReduction: red,
    origin: [0, 0],
    mesh: { gear: 0 },
    generator: 'spur-rack@1',
    rootFillet: filletR,
  });

  return {
    ...doc,
    parameters: {
      rackModuleMM: m,
      pinionTeeth: zPinion,
      rackTeeth: zRack,
      faceWidthMM: faceW,
      rackHeightMM: rackH,
    },
  };
}
