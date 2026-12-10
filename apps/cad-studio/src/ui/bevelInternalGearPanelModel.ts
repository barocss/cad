import {
  bevelGearDimensions,
  checkBevelGearPair,
  checkInternalGearPair,
  internalGearCenterDistance,
  internalGearDimensions,
  type BevelGearPairCheck,
  type InternalGearPairCheck,
} from '@barocss/cad-parts';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';

export type GearPairMode = 'bevel' | 'internal-ring';

export interface BevelPairInput {
  readonly moduleMM: number;
  readonly pinionTeeth: number;
  readonly gearTeeth: number;
  readonly shaftAngleDeg: number;
  readonly faceWidthMM: number;
  readonly boreMM: number;
}

export interface BevelPairPreset {
  readonly id: string;
  readonly label: string;
  readonly input: BevelPairInput;
}

export const BEVEL_PAIR_PRESETS: readonly BevelPairPreset[] = [
  {
    id: 'miter-1-1-m2',
    label: '90° Miter Bevel Pair 1:1 (m=2 · 20T:20T)',
    input: {
      moduleMM: 2,
      pinionTeeth: 20,
      gearTeeth: 20,
      shaftAngleDeg: 90,
      faceWidthMM: 8,
      boreMM: 10,
    },
  },
  {
    id: 'reducer-2-1-m2',
    label: '90° Right-Angle Reducer 2:1 (m=2 · 16T:32T)',
    input: {
      moduleMM: 2,
      pinionTeeth: 16,
      gearTeeth: 32,
      shaftAngleDeg: 90,
      faceWidthMM: 9,
      boreMM: 10,
    },
  },
  {
    id: 'compact-1-5-m1-5',
    label: 'Compact Servo Bevel 1.5:1 (m=1.5 · 18T:27T)',
    input: {
      moduleMM: 1.5,
      pinionTeeth: 18,
      gearTeeth: 27,
      shaftAngleDeg: 90,
      faceWidthMM: 7,
      boreMM: 8,
    },
  },
];

export interface InternalRingPairInput {
  readonly moduleMM: number;
  readonly pinionTeeth: number;
  readonly ringTeeth: number;
  readonly faceWidthMM: number;
  readonly rimThicknessMM: number;
  readonly pinionBoreMM: number;
}

export interface InternalRingPairPreset {
  readonly id: string;
  readonly label: string;
  readonly input: InternalRingPairInput;
}

export const INTERNAL_RING_PRESETS: readonly InternalRingPairPreset[] = [
  {
    id: 'planetary-ring-m2',
    label: 'Planetary Ring & Planet (m=2 · 18T / 54T Ring)',
    input: {
      moduleMM: 2,
      pinionTeeth: 18,
      ringTeeth: 54,
      faceWidthMM: 14,
      rimThicknessMM: 8,
      pinionBoreMM: 10,
    },
  },
  {
    id: 'actuator-ring-m1-5',
    label: 'Compact Hub Drive Ring (m=1.5 · 16T / 48T Ring)',
    input: {
      moduleMM: 1.5,
      pinionTeeth: 16,
      ringTeeth: 48,
      faceWidthMM: 10,
      rimThicknessMM: 6,
      pinionBoreMM: 8,
    },
  },
  {
    id: 'heavy-ring-m2-5',
    label: 'Heavy Winch Ring Gear (m=2.5 · 20T / 60T Ring)',
    input: {
      moduleMM: 2.5,
      pinionTeeth: 20,
      ringTeeth: 60,
      faceWidthMM: 18,
      rimThicknessMM: 10,
      pinionBoreMM: 14,
    },
  },
];

export interface BevelPairEval {
  readonly check: BevelGearPairCheck;
  readonly faceToConeRatio: number;
  readonly valid: boolean;
}

export interface InternalRingPairEval {
  readonly check: InternalGearPairCheck;
  readonly ringTipDiameterMM: number;
  readonly ringRootDiameterMM: number;
  readonly rimDiameterMM: number;
  readonly centerDistanceMM: number;
  readonly valid: boolean;
}

export function getBevelPairPreset(id: string): BevelPairPreset {
  return BEVEL_PAIR_PRESETS.find(p => p.id === id) ?? BEVEL_PAIR_PRESETS[0];
}

export function getInternalRingPreset(id: string): InternalRingPairPreset {
  return INTERNAL_RING_PRESETS.find(p => p.id === id) ?? INTERNAL_RING_PRESETS[0];
}

export function evaluateBevelPairPanel(input: BevelPairInput): BevelPairEval {
  const m = Math.max(0.8, Math.min(8, input.moduleMM));
  const z1 = Math.max(12, Math.min(50, Math.round(input.pinionTeeth)));
  const z2 = Math.max(12, Math.min(60, Math.round(input.gearTeeth)));
  const sigma = Math.max(45, Math.min(135, input.shaftAngleDeg));
  const coneEst = 0.5 * m * Math.hypot(z1, z2);
  const faceW = Math.max(3, Math.min(Math.floor(coneEst * 0.3), input.faceWidthMM));
  const bore = Math.max(0, Math.min(Math.floor(m * Math.min(z1, z2) * 0.28), input.boreMM));

  const g1Spec = {
    module: m,
    teeth: z1,
    mateTeeth: z2,
    shaftAngle: sigma,
    faceWidth: faceW,
    boreDiameter: bore,
    toothThicknessReduction: 0.03 * m,
  };
  const g2Spec = {
    module: m,
    teeth: z2,
    mateTeeth: z1,
    shaftAngle: sigma,
    faceWidth: faceW,
    boreDiameter: bore,
    toothThicknessReduction: 0.03 * m,
  };
  bevelGearDimensions(g1Spec);
  bevelGearDimensions(g2Spec);
  const check = checkBevelGearPair(g1Spec, g2Spec, { samples: 32 });
  const faceToConeRatio = faceW / check.coneDistance;
  const valid = !check.sweep.interference && check.usableContactRatio >= 1.1;

  return {
    check,
    faceToConeRatio,
    valid,
  };
}

export function buildBevelPairStudioDoc(input: BevelPairInput): StudioDoc {
  const m = Math.max(0.8, Math.min(8, input.moduleMM));
  const z1 = Math.max(12, Math.min(50, Math.round(input.pinionTeeth)));
  const z2 = Math.max(12, Math.min(60, Math.round(input.gearTeeth)));
  const sigma = Math.max(45, Math.min(135, input.shaftAngleDeg));
  const coneEst = 0.5 * m * Math.hypot(z1, z2);
  const faceW = Math.max(3, Math.min(Math.floor(coneEst * 0.3), input.faceWidthMM));
  const bore = Math.max(0, Math.min(Math.floor(m * Math.min(z1, z2) * 0.28), input.boreMM));
  const red = Number((0.03 * m).toFixed(3));

  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'bevel-gear',
    module: m,
    teeth: z1,
    mateTeeth: z2,
    shaftAngle: sigma,
    faceWidth: faceW,
    ...(bore >= 4 ? { bore } : {}),
    thicknessReduction: red,
    center: [0, 0],
    generator: 'bevel-gear@0',
  });
  doc = withNode(doc, {
    kind: 'bevel-gear',
    module: m,
    teeth: z2,
    mateTeeth: z1,
    shaftAngle: sigma,
    faceWidth: faceW,
    ...(bore >= 4 ? { bore } : {}),
    thicknessReduction: red,
    center: [0, 0],
    mesh: { gear: 0 },
    generator: 'bevel-gear@0',
  });

  return {
    ...doc,
    parameters: {
      bevelModuleMM: m,
      bevelPinionTeeth: z1,
      bevelGearTeeth: z2,
      bevelFaceWidthMM: faceW,
    },
  };
}

export function evaluateInternalRingPanel(input: InternalRingPairInput): InternalRingPairEval {
  const m = Math.max(0.8, Math.min(8, input.moduleMM));
  const z1 = Math.max(12, Math.min(40, Math.round(input.pinionTeeth)));
  const z2 = Math.max(z1 + 14, Math.min(120, Math.round(input.ringTeeth)));
  const faceW = Math.max(4, Math.min(60, input.faceWidthMM));
  const rimThick = Math.max(Math.ceil(1.6 * m), input.rimThicknessMM);
  const rimDiameterMM = Number((m * (z2 + 2.5) + 2 * rimThick).toFixed(2));
  const red = Number((0.03 * m).toFixed(3));

  const ringSpec = {
    module: m,
    teeth: z2,
    faceWidth: faceW,
    rimDiameter: rimDiameterMM,
    toothThicknessReduction: red,
  };
  const pinionSpec = {
    module: m,
    teeth: z1,
    faceWidth: faceW,
    toothThicknessReduction: red,
    rootPolicy: 'generated' as const,
  };

  const ringDim = internalGearDimensions(ringSpec);
  const centerDistanceMM = internalGearCenterDistance(pinionSpec, ringSpec);
  const check = checkInternalGearPair(pinionSpec, ringSpec, { samples: 36 });
  const valid = !check.sweep.interference && check.usableContactRatio >= 1.1;

  return {
    check,
    ringTipDiameterMM: 2 * ringDim.ra,
    ringRootDiameterMM: 2 * ringDim.rf,
    rimDiameterMM,
    centerDistanceMM,
    valid,
  };
}

export function buildInternalRingStudioDoc(input: InternalRingPairInput): StudioDoc {
  const m = Math.max(0.8, Math.min(8, input.moduleMM));
  const z1 = Math.max(12, Math.min(40, Math.round(input.pinionTeeth)));
  const z2 = Math.max(z1 + 14, Math.min(120, Math.round(input.ringTeeth)));
  const faceW = Math.max(4, Math.min(60, input.faceWidthMM));
  const rimThick = Math.max(Math.ceil(1.6 * m), input.rimThicknessMM);
  const rimDiameterMM = Number((m * (z2 + 2.5) + 2 * rimThick).toFixed(2));
  const red = Number((0.03 * m).toFixed(3));
  const maxBore = Math.max(2, Math.floor(m * (z1 - 4) * 0.65));
  const bore = Math.max(2, Math.min(maxBore, input.pinionBoreMM));
  const centerDist = Number((0.5 * m * (z2 - z1)).toFixed(4));

  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'internal-gear',
    module: m,
    teeth: z2,
    faceWidth: faceW,
    rim: rimDiameterMM,
    thicknessReduction: red,
    center: [0, 0],
    generator: 'internal-gear@0',
  });
  doc = withNode(doc, {
    kind: 'gear',
    module: m,
    teeth: z1,
    faceWidth: faceW,
    bore,
    thicknessReduction: red,
    center: [centerDist, 0],
    generator: 'spur-gear@1',
  });

  return {
    ...doc,
    parameters: {
      ringModuleMM: m,
      ringTeeth: z2,
      pinionTeeth: z1,
      ringRimDiaMM: rimDiameterMM,
    },
  };
}
