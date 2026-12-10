import {
  SHAFT_MATERIALS,
  analyzeSteppedShaft,
  type ShaftMaterialId,
  type ShaftSurfaceFinish,
  type SteppedShaftAnalysisResult,
  type SteppedShaftLoadSpec,
  type SteppedShaftSegmentSpec,
} from '@barocss/cad-cae/mechanical';

export type SteppedShaftPresetId = 'gearbox-countershaft' | 'overhung-pump' | 'cnc-spindle';

export interface SteppedShaftPresetOption {
  readonly id: SteppedShaftPresetId;
  readonly label: string;
  readonly subtitle: string;
  readonly defaultRpm: number;
  readonly defaultTorqueNm: number;
  readonly defaultRadialLoadN: number;
  readonly defaultFilletMM: number;
  readonly defaultCenterDiaMM: number;
}

export interface ShaftMaterialOption {
  readonly id: ShaftMaterialId;
  readonly label: string;
}

export const STEPPED_SHAFT_PRESETS: readonly SteppedShaftPresetOption[] = [
  {
    id: 'gearbox-countershaft',
    label: 'Gearbox Countershaft (2 Gears)',
    subtitle: 'Straddle-mounted 280 mm shaft with helical pinion & bull gear',
    defaultRpm: 1800,
    defaultTorqueNm: 180,
    defaultRadialLoadN: 3200,
    defaultFilletMM: 2.5,
    defaultCenterDiaMM: 42,
  },
  {
    id: 'overhung-pump',
    label: 'Overhung Pump Impeller Shaft',
    subtitle: 'Cantilevered 320 mm rotor with overhung impeller radial load',
    defaultRpm: 3000,
    defaultTorqueNm: 120,
    defaultRadialLoadN: 2400,
    defaultFilletMM: 3.0,
    defaultCenterDiaMM: 38,
  },
  {
    id: 'cnc-spindle',
    label: 'High-Speed CNC Spindle (Hollow)',
    subtitle: 'Hollow drawbar spindle checked for Rayleigh-Ritz whirling',
    defaultRpm: 12000,
    defaultTorqueNm: 45,
    defaultRadialLoadN: 1200,
    defaultFilletMM: 3.0,
    defaultCenterDiaMM: 52,
  },
] as const;

export const SHAFT_MATERIAL_OPTIONS: readonly ShaftMaterialOption[] = [
  { id: 'aisi-4140-qt', label: 'AISI 4140 Q&T (655 MPa Yld)' },
  { id: 'aisi-4340-qt', label: 'AISI 4340 Q&T (860 MPa Yld)' },
  { id: 'aisi-1045-cd', label: 'AISI 1045 CD (530 MPa Yld)' },
  { id: 'aisi-1020-cd', label: 'AISI 1020 CD (390 MPa Yld)' },
  { id: 'stainless-17-4ph', label: '17-4PH H900 (1170 MPa Yld)' },
  { id: 'stainless-304', label: 'Stainless 304 (215 MPa Yld)' },
  { id: 'aluminum-7075-t6', label: 'Al 7075-T6 (503 MPa Yld)' },
] as const;

export const SHAFT_FINISH_OPTIONS: readonly { readonly value: ShaftSurfaceFinish; readonly label: string }[] = [
  { value: 'ground', label: 'Precision Ground' },
  { value: 'machined', label: 'CNC Turned / Machined' },
  { value: 'hot-rolled', label: 'Hot-Rolled' },
] as const;

export interface SteppedShaftCalcInput {
  readonly presetId: SteppedShaftPresetId;
  readonly material: ShaftMaterialId;
  readonly surfaceFinish: ShaftSurfaceFinish;
  readonly operatingRpm: number;
  readonly torqueNm: number;
  readonly radialLoadN: number;
  readonly centerDiameterMM: number;
  readonly shoulderFilletMM: number;
}

export interface ShaftSvgRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface ShaftSvgDiagramModel {
  readonly width: number;
  readonly height: number;
  readonly segmentRects: readonly ShaftSvgRect[];
  readonly deflectionPoints: string;
  readonly bearingAX: number;
  readonly bearingBX: number;
  readonly criticalX: number;
}

export function getSteppedShaftPreset(id: SteppedShaftPresetId): SteppedShaftPresetOption {
  return STEPPED_SHAFT_PRESETS.find(p => p.id === id) ?? STEPPED_SHAFT_PRESETS[0];
}

export function getShaftMaterialMeta(id: ShaftMaterialId) {
  return SHAFT_MATERIALS[id];
}

export function buildSteppedShaftConfig(input: SteppedShaftCalcInput): {
  readonly segments: readonly SteppedShaftSegmentSpec[];
  readonly bearingAXMM: number;
  readonly bearingBXMM: number;
  readonly loads: readonly SteppedShaftLoadSpec[];
} {
  const dMid = Math.max(16, input.centerDiameterMM);
  const dBrg = Math.max(12, Math.round(dMid * 0.72));
  const dEnd = Math.max(10, Math.round(dMid * 0.62));
  const rFil = Math.max(0.5, input.shoulderFilletMM);
  const T = Math.max(0, input.torqueNm);
  const Fr = Math.max(50, input.radialLoadN);

  if (input.presetId === 'overhung-pump') {
    const segments: SteppedShaftSegmentSpec[] = [
      { id: 'brg-a', lengthMM: 55, outerDiameterMM: dBrg, rightFilletRadiusMM: rFil },
      { id: 'span', lengthMM: 135, outerDiameterMM: dMid, leftFilletRadiusMM: rFil, rightFilletRadiusMM: rFil },
      { id: 'brg-b', lengthMM: 50, outerDiameterMM: dBrg, leftFilletRadiusMM: rFil, rightFilletRadiusMM: rFil },
      { id: 'impeller', lengthMM: 80, outerDiameterMM: dEnd, leftFilletRadiusMM: rFil, hasKeyway: true },
    ];
    return {
      segments,
      bearingAXMM: 27.5,
      bearingBXMM: 215,
      loads: [
        { id: 'coupling', xMM: 15, torqueTxNm: T },
        { id: 'impeller', xMM: 295, radialFyN: -Fr, radialFzN: Fr * 0.25, torqueTxNm: -T, attachedMassKg: 4.5 },
      ],
    };
  }

  if (input.presetId === 'cnc-spindle') {
    const bore = Math.max(8, Math.round(dMid * 0.36));
    const segments: SteppedShaftSegmentSpec[] = [
      { id: 'rear-brg', lengthMM: 60, outerDiameterMM: dBrg, innerDiameterMM: bore, rightFilletRadiusMM: rFil },
      { id: 'body', lengthMM: 160, outerDiameterMM: dMid, innerDiameterMM: bore, leftFilletRadiusMM: rFil, rightFilletRadiusMM: rFil },
      { id: 'front-brg', lengthMM: 60, outerDiameterMM: dBrg, innerDiameterMM: bore, leftFilletRadiusMM: rFil, rightFilletRadiusMM: rFil },
      { id: 'nose', lengthMM: 45, outerDiameterMM: dEnd, innerDiameterMM: bore, leftFilletRadiusMM: rFil },
    ];
    return {
      segments,
      bearingAXMM: 30,
      bearingBXMM: 250,
      loads: [
        { id: 'motor-drive', xMM: 110, torqueTxNm: T, attachedMassKg: 2.2 },
        { id: 'tool-cut', xMM: 315, radialFyN: -Fr, radialFzN: Fr * 0.35, torqueTxNm: -T, attachedMassKg: 1.4 },
      ],
    };
  }

  // gearbox-countershaft (default)
  const segments: SteppedShaftSegmentSpec[] = [
    { id: 'brg-a', lengthMM: 45, outerDiameterMM: dBrg, rightFilletRadiusMM: rFil },
    { id: 'gear-1', lengthMM: 85, outerDiameterMM: dMid, leftFilletRadiusMM: rFil, hasKeyway: true },
    { id: 'spacer', lengthMM: 30, outerDiameterMM: Math.round(dMid * 1.15), leftFilletRadiusMM: rFil, rightFilletRadiusMM: rFil },
    { id: 'gear-2', lengthMM: 75, outerDiameterMM: dMid, rightFilletRadiusMM: rFil, hasKeyway: true },
    { id: 'brg-b', lengthMM: 45, outerDiameterMM: dBrg, leftFilletRadiusMM: rFil },
  ];
  return {
    segments,
    bearingAXMM: 22.5,
    bearingBXMM: 257.5,
    loads: [
      { id: 'gear-in', xMM: 88, radialFyN: -Fr, radialFzN: Fr * 0.36, torqueTxNm: T, attachedMassKg: 3.8 },
      { id: 'gear-out', xMM: 198, radialFyN: Fr * 0.65, radialFzN: -Fr * 0.55, torqueTxNm: -T, attachedMassKg: 2.6 },
    ],
  };
}

export function runSteppedShaftCalculation(input: SteppedShaftCalcInput): {
  readonly result: SteppedShaftAnalysisResult;
  readonly diagram: ShaftSvgDiagramModel;
} {
  const cfg = buildSteppedShaftConfig(input);
  const result = analyzeSteppedShaft({
    segments: cfg.segments,
    bearingAXMM: cfg.bearingAXMM,
    bearingBXMM: cfg.bearingBXMM,
    loads: cfg.loads,
    material: input.material,
    surfaceFinish: input.surfaceFinish,
    operatingRpm: Math.max(10, input.operatingRpm),
    reliability: 0.99,
  });

  const width = 264;
  const height = 112;
  const padX = 14;
  const midY = 50;
  const totalL = Math.max(1, result.totalLengthMM);
  const maxDia = Math.max(10, ...cfg.segments.map(s => s.outerDiameterMM));
  const sx = (width - padX * 2) / totalL;
  const sy = 36 / maxDia;

  let xCursor = 0;
  const segmentRects: ShaftSvgRect[] = cfg.segments.map(seg => {
    const rx = padX + xCursor * sx;
    const rw = seg.lengthMM * sx;
    const rh = seg.outerDiameterMM * sy;
    xCursor += seg.lengthMM;
    return {
      x: Number(rx.toFixed(1)),
      y: Number((midY - rh * 0.5).toFixed(1)),
      w: Number(rw.toFixed(1)),
      h: Number(rh.toFixed(1)),
    };
  });

  const maxDisp = Math.max(1e-6, result.maxDeflectionMM);
  const deflectionPoints = result.stations
    .map(st => {
      const px = padX + st.xMM * sx;
      const py = midY + (st.resultantDeflectionMM / maxDisp) * 34;
      return `${px.toFixed(1)},${py.toFixed(1)}`;
    })
    .join(' ');

  return {
    result,
    diagram: {
      width,
      height,
      segmentRects,
      deflectionPoints,
      bearingAX: Number((padX + cfg.bearingAXMM * sx).toFixed(1)),
      bearingBX: Number((padX + cfg.bearingBXMM * sx).toFixed(1)),
      criticalX: Number((padX + result.criticalStationXMM * sx).toFixed(1)),
    },
  };
}

export function formatShaftSf(sf: number): string {
  if (!Number.isFinite(sf)) return '∞';
  if (sf > 99) return '>99×';
  return `${sf.toFixed(2)}×`;
}
