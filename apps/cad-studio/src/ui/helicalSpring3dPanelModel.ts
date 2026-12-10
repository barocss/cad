import {
  springDimensions,
  type SpringDimensions,
} from '@barocss/cad-parts';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';

export type HelicalSpringEndsKind = 'open' | 'closed' | 'closed-ground';

export interface HelicalSpring3dInput {
  readonly wireDiameterMM: number;
  readonly meanDiameterMM: number;
  readonly activeCoils: number;
  readonly pitchMM: number;
  readonly ends: HelicalSpringEndsKind;
  readonly hand: 'right' | 'left';
  readonly shearModulusMPa: number;
  readonly loadN: number;
}

export interface HelicalSpring3dPreset {
  readonly id: string;
  readonly label: string;
  readonly input: HelicalSpring3dInput;
}

export const HELICAL_ENDS_OPTIONS: readonly {
  readonly value: HelicalSpringEndsKind;
  readonly label: string;
}[] = [
  { value: 'closed-ground', label: 'Closed & Ground Ends' },
  { value: 'closed', label: 'Closed (Squared) Ends' },
  { value: 'open', label: 'Open Ends' },
];

export const HELICAL_SPRING_3D_PRESETS: readonly HelicalSpring3dPreset[] = [
  {
    id: 'die-return-comp',
    label: 'Die Return Compression Spring (Ø2.5 Wire · 6 Coils)',
    input: {
      wireDiameterMM: 2.5,
      meanDiameterMM: 18,
      activeCoils: 6,
      pitchMM: 7.0,
      ends: 'closed-ground',
      hand: 'right',
      shearModulusMPa: 79300,
      loadN: 180,
    },
  },
  {
    id: 'valve-spring-comp',
    label: 'Valve Actuation Spring (Ø3.2 Wire · 5 Coils)',
    input: {
      wireDiameterMM: 3.2,
      meanDiameterMM: 24,
      activeCoils: 5,
      pitchMM: 9.0,
      ends: 'closed-ground',
      hand: 'right',
      shearModulusMPa: 79300,
      loadN: 320,
    },
  },
  {
    id: 'light-plunger-open',
    label: 'Plunger Detent Open Spring (Ø1.6 Wire · 7 Coils)',
    input: {
      wireDiameterMM: 1.6,
      meanDiameterMM: 12,
      activeCoils: 7,
      pitchMM: 5.0,
      ends: 'open',
      hand: 'right',
      shearModulusMPa: 79300,
      loadN: 55,
    },
  },
];

export interface HelicalSpring3dEval {
  readonly dimensions: SpringDimensions;
  readonly allowableShearMPa: number;
  readonly stressSafe: boolean;
}

export function getHelicalSpring3dPreset(id: string): HelicalSpring3dPreset {
  return HELICAL_SPRING_3D_PRESETS.find(p => p.id === id) ?? HELICAL_SPRING_3D_PRESETS[0];
}

function clampSpringInput(input: HelicalSpring3dInput): HelicalSpring3dInput {
  const d = Math.max(0.5, Math.min(12, input.wireDiameterMM));
  const D = Math.max(d * 4, Math.min(120, input.meanDiameterMM));
  const na = Math.max(2, Math.min(20, Math.round(input.activeCoils)));
  const p = Math.max(d * 1.4, Math.min(D * 0.8, input.pitchMM));
  return {
    ...input,
    wireDiameterMM: d,
    meanDiameterMM: D,
    activeCoils: na,
    pitchMM: p,
    shearModulusMPa: Math.max(20000, input.shearModulusMPa),
    loadN: Math.max(0, input.loadN),
  };
}

export function evaluateHelicalSpring3dPanel(
  rawInput: HelicalSpring3dInput,
): HelicalSpring3dEval {
  const input = clampSpringInput(rawInput);
  const dimensions = springDimensions({
    wireDiameter: input.wireDiameterMM,
    meanDiameter: input.meanDiameterMM,
    activeCoils: input.activeCoils,
    pitch: input.pitchMM,
    ends: input.ends,
    hand: input.hand,
    shearModulus: input.shearModulusMPa,
    load: input.loadN,
  });
  // ASTM A228 music wire approximate allowable static shear (~0.45 * Sut, Sut ~ 1800 MPa)
  const allowableShearMPa = 810;
  const peakStress = dimensions.load?.shearStress ?? 0;
  return {
    dimensions,
    allowableShearMPa,
    stressSafe: peakStress <= allowableShearMPa,
  };
}

export function buildHelicalSpringStudioDoc(rawInput: HelicalSpring3dInput): StudioDoc {
  const input = clampSpringInput(rawInput);
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'spring',
    wire: input.wireDiameterMM,
    diameter: input.meanDiameterMM,
    activeCoils: input.activeCoils,
    pitch: input.pitchMM,
    hand: input.hand,
    ends: input.ends,
    shearModulus: input.shearModulusMPa,
    shearModulusEstimate: true,
    load: input.loadN,
    center: [0, 0],
    generator: 'spring@0',
  });
  return {
    ...doc,
    parameters: {
      springWireMM: input.wireDiameterMM,
      springMeanDiaMM: input.meanDiameterMM,
      springActiveCoils: input.activeCoils,
      springPitchMM: input.pitchMM,
    },
  };
}
