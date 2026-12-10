import {
  analyzeColdFormedSteelCSection,
  analyzeCraneRunwayGirder,
  analyzePlateGirderShear,
  analyzeSteelWebCripplingAisc,
  type ColdFormedCSectionInput,
  type ColdFormedCSectionResult,
  type ColdFormedSteelGrade,
  type CraneRunwayGirderInput,
  type CraneRunwayGirderResult,
  type CraneServiceClass,
  type PlateGirderShearInput,
  type PlateGirderShearResult,
  type SteelWebCripplingInput,
  type SteelWebCripplingResult,
} from '@barocss/cad-cae/structural';

// ---------------------------------------------------------------------------
// AISC Design Guide 7 / CMAA Overhead Crane Runway Girder
// ---------------------------------------------------------------------------

export type CraneGirderPresetId = 'shop-10t-pendant' | 'bay-25t-cab' | 'mill-50t-heavy';

export interface CraneGirderPreset {
  readonly id: CraneGirderPresetId;
  readonly label: string;
  readonly input: CraneRunwayGirderInput;
}

export const CRANE_SERVICE_OPTIONS: readonly {
  readonly value: CraneServiceClass;
  readonly label: string;
}[] = [
  { value: 'pendant-light', label: 'Pendant Light (10% Imp, L/600)' },
  { value: 'cab-standard', label: 'Cab Standard (25% Imp, L/800)' },
  { value: 'heavy-steel-mill', label: 'Heavy Mill (25% Imp, L/1000)' },
];

export const CRANE_GIRDER_PRESETS: readonly CraneGirderPreset[] = [
  {
    id: 'shop-10t-pendant',
    label: '10-Tonne Shop Runway (W24×84 + C12 Cap, 9 m)',
    input: {
      spanM: 9.0,
      maxStaticWheelLoadKN: 85,
      wheelSpacingM: 3.2,
      ratedCapacityKN: 100,
      trolleyWeightKN: 22,
      wheelsOnGirder: 2,
      serviceClass: 'pendant-light',
      girderSelfWeightKNPerM: 1.8,
      momentOfInertiaIxMM4: 1.12e9,
      sectionModulusSxMM3: 3.65e6,
      topFlangeInertiaIyMM4: 9.2e7,
      topFlangeModulusSyMM3: 5.8e5,
      yieldStrengthMPa: 345,
    },
  },
  {
    id: 'bay-25t-cab',
    label: '25-Tonne Cab Bay Runway (W30×116 + C15, 10 m)',
    input: {
      spanM: 10.0,
      maxStaticWheelLoadKN: 185,
      wheelSpacingM: 3.8,
      ratedCapacityKN: 250,
      trolleyWeightKN: 45,
      wheelsOnGirder: 2,
      serviceClass: 'cab-standard',
      girderSelfWeightKNPerM: 2.6,
      momentOfInertiaIxMM4: 2.75e9,
      sectionModulusSxMM3: 6.9e6,
      topFlangeInertiaIyMM4: 2.2e8,
      topFlangeModulusSyMM3: 1.1e6,
      yieldStrengthMPa: 345,
    },
  },
  {
    id: 'mill-50t-heavy',
    label: '50-Tonne Mill Box/Plate Runway (12 m)',
    input: {
      spanM: 12.0,
      maxStaticWheelLoadKN: 320,
      wheelSpacingM: 4.5,
      ratedCapacityKN: 500,
      trolleyWeightKN: 85,
      wheelsOnGirder: 2,
      serviceClass: 'heavy-steel-mill',
      girderSelfWeightKNPerM: 4.2,
      momentOfInertiaIxMM4: 8.5e9,
      sectionModulusSxMM3: 1.45e7,
      topFlangeInertiaIyMM4: 5.5e8,
      topFlangeModulusSyMM3: 2.2e6,
      yieldStrengthMPa: 345,
    },
  },
];

export function getCraneGirderPreset(id: CraneGirderPresetId): CraneGirderPreset {
  return CRANE_GIRDER_PRESETS.find(p => p.id === id) ?? CRANE_GIRDER_PRESETS[0];
}

export function evaluateCraneGirderPanel(
  input: CraneRunwayGirderInput,
): CraneRunwayGirderResult {
  return analyzeCraneRunwayGirder(input);
}

// ---------------------------------------------------------------------------
// AISC 360 Ch. G Stiffened Plate Girder Tension-Field Shear Buckling
// ---------------------------------------------------------------------------

export type PlateShearPresetId =
  | 'bridge-stiffened-tfa'
  | 'transfer-girder-deep'
  | 'unstiffened-rolled-web';

export interface PlateShearPreset {
  readonly id: PlateShearPresetId;
  readonly label: string;
  readonly input: PlateGirderShearInput;
}

export const PLATE_SHEAR_PRESETS: readonly PlateShearPreset[] = [
  {
    id: 'bridge-stiffened-tfa',
    label: 'Highway Bridge Plate Girder (h=1600, a/h=1.25)',
    input: {
      webDepthMm: 1600,
      webThicknessMm: 12,
      stiffenerSpacingMm: 2000,
      compFlangeWidthMm: 450,
      compFlangeThicknessMm: 32,
      yieldStressMpa: 345,
      enableTensionFieldAction: true,
      appliedShearVuKn: 1900,
      providedStiffenerInertiaMm4: 2.2e7,
    },
  },
  {
    id: 'transfer-girder-deep',
    label: 'Deep Building Transfer Girder (h=1200, tw=10)',
    input: {
      webDepthMm: 1200,
      webThicknessMm: 10,
      stiffenerSpacingMm: 1500,
      compFlangeWidthMm: 380,
      compFlangeThicknessMm: 28,
      yieldStressMpa: 345,
      enableTensionFieldAction: true,
      appliedShearVuKn: 1300,
      providedStiffenerInertiaMm4: 1.0e7,
    },
  },
  {
    id: 'unstiffened-rolled-web',
    label: 'Unstiffened Compact Web (h=600, tw=12)',
    input: {
      webDepthMm: 600,
      webThicknessMm: 12,
      stiffenerSpacingMm: 2400,
      compFlangeWidthMm: 260,
      compFlangeThicknessMm: 20,
      yieldStressMpa: 345,
      enableTensionFieldAction: false,
      appliedShearVuKn: 1100,
    },
  },
];

export function getPlateShearPreset(id: PlateShearPresetId): PlateShearPreset {
  return PLATE_SHEAR_PRESETS.find(p => p.id === id) ?? PLATE_SHEAR_PRESETS[0];
}

export function evaluatePlateShearPanel(
  input: PlateGirderShearInput,
): PlateGirderShearResult {
  return analyzePlateGirderShear(input);
}

// ---------------------------------------------------------------------------
// AISC 360 §J10 Concentrated Load Web Yielding, Crippling & Buckling
// ---------------------------------------------------------------------------

export type WebCripplingPresetId =
  | 'interior-column-seat'
  | 'end-bearing-support'
  | 'opposed-moment-flange';

export interface WebCripplingPreset {
  readonly id: WebCripplingPresetId;
  readonly label: string;
  readonly input: SteelWebCripplingInput;
}

export const WEB_CRIPPLING_PRESETS: readonly WebCripplingPreset[] = [
  {
    id: 'interior-column-seat',
    label: 'W24×76 Interior Column Bearing Seat',
    input: {
      sectionDepthMm: 607,
      webThicknessMm: 11.2,
      flangeThicknessMm: 17.3,
      filletDistanceKMm: 34.8,
      bearingLengthLbMm: 150,
      distanceFromMemberEndMm: 800,
      factoredLoadKn: 680,
      webYieldStrengthMpa: 345,
      opposedFlangeForces: false,
    },
  },
  {
    id: 'end-bearing-support',
    label: 'W21×62 End Bearing Support (Near End)',
    input: {
      sectionDepthMm: 533,
      webThicknessMm: 10.2,
      flangeThicknessMm: 15.6,
      filletDistanceKMm: 31.0,
      bearingLengthLbMm: 120,
      distanceFromMemberEndMm: 100,
      factoredLoadKn: 420,
      webYieldStrengthMpa: 345,
      opposedFlangeForces: false,
    },
  },
  {
    id: 'opposed-moment-flange',
    label: 'W18×55 Opposed Moment-Frame Flange Loads',
    input: {
      sectionDepthMm: 460,
      webThicknessMm: 9.9,
      flangeThicknessMm: 16.0,
      filletDistanceKMm: 30.0,
      bearingLengthLbMm: 140,
      distanceFromMemberEndMm: 600,
      factoredLoadKn: 720,
      webYieldStrengthMpa: 345,
      opposedFlangeForces: true,
    },
  },
];

export function getWebCripplingPreset(id: WebCripplingPresetId): WebCripplingPreset {
  return WEB_CRIPPLING_PRESETS.find(p => p.id === id) ?? WEB_CRIPPLING_PRESETS[0];
}

export function evaluateWebCripplingPanel(
  input: SteelWebCripplingInput,
): SteelWebCripplingResult {
  return analyzeSteelWebCripplingAisc(input);
}

// ---------------------------------------------------------------------------
// AISI S100 Cold-Formed Steel Lipped C-Section (Winter Effective Width)
// ---------------------------------------------------------------------------

export type CfsPresetId = 'stud-200s50-54' | 'purlin-250c75-68' | 'light-track-150t40';

export interface CfsPreset {
  readonly id: CfsPresetId;
  readonly label: string;
  readonly input: ColdFormedCSectionInput;
}

export const CFS_GRADE_OPTIONS: readonly {
  readonly value: Exclude<ColdFormedSteelGrade, 'custom'>;
  readonly label: string;
}[] = [
  { value: 'grade50', label: 'Grade 50 (345 MPa / 50 ksi)' },
  { value: 'grade55', label: 'Grade 55 (379 MPa / 55 ksi)' },
  { value: 'grade33', label: 'Grade 33 (228 MPa / 33 ksi)' },
];

export const CFS_PRESETS: readonly CfsPreset[] = [
  {
    id: 'stud-200s50-54',
    label: '200S50-54 Structural Wall Stud (1.44 mm)',
    input: {
      depthMm: 203,
      flangeWidthMm: 50.8,
      lipLengthMm: 15.9,
      thicknessMm: 1.44,
      grade: 'grade50',
      appliedMomentKnM: 5.5,
      appliedAxialKn: 18,
    },
  },
  {
    id: 'purlin-250c75-68',
    label: '250C75-68 Roof Purlin C-Channel (1.81 mm)',
    input: {
      depthMm: 254,
      flangeWidthMm: 76.2,
      lipLengthMm: 20.0,
      thicknessMm: 1.81,
      grade: 'grade55',
      appliedMomentKnM: 12.0,
      appliedAxialKn: 10,
    },
  },
  {
    id: 'light-track-150t40',
    label: '150T40 Unstiffened Track (1.15 mm)',
    input: {
      depthMm: 152,
      flangeWidthMm: 41.3,
      lipLengthMm: 0,
      thicknessMm: 1.15,
      grade: 'grade33',
      appliedMomentKnM: 0.9,
      appliedAxialKn: 3,
    },
  },
];

export function getCfsPreset(id: CfsPresetId): CfsPreset {
  return CFS_PRESETS.find(p => p.id === id) ?? CFS_PRESETS[0];
}

export function evaluateCfsPanel(input: ColdFormedCSectionInput): ColdFormedCSectionResult {
  return analyzeColdFormedSteelCSection(input);
}
