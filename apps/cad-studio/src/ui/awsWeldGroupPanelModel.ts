import {
  AWS_WELD_ELECTRODES,
  analyzeFilletWeldGroup,
  buildBoxWeldPattern,
  buildCChannelWeldPattern,
  buildParallelWeldPattern,
  type AwsWeldElectrodeId,
  type FilletWeldGroupResult,
  type WeldLineSegmentSpec,
} from '@barocss/cad-cae/mechanical';

export type WeldPatternKind = 'c-channel' | 'box' | 'parallel';

export interface WeldPatternOption {
  readonly id: WeldPatternKind;
  readonly label: string;
}

export interface WeldElectrodeOption {
  readonly id: AwsWeldElectrodeId;
  readonly label: string;
}

export const WELD_PATTERN_OPTIONS: readonly WeldPatternOption[] = [
  { id: 'c-channel', label: '3-Sided C-Channel Bracket' },
  { id: 'box', label: '4-Sided All-Around Box' },
  { id: 'parallel', label: '2 Parallel Fillet Seams' },
] as const;

export const WELD_ELECTRODE_OPTIONS: readonly WeldElectrodeOption[] = [
  { id: 'E60XX', label: 'E60XX (128 MPa allow)' },
  { id: 'E70XX', label: 'E70XX (145 MPa allow)' },
  { id: 'E80XX', label: 'E80XX (165 MPa allow)' },
  { id: 'E90XX', label: 'E90XX (186 MPa allow)' },
  { id: 'E100XX', label: 'E100XX (207 MPa allow)' },
  { id: 'E110XX', label: 'E110XX (227 MPa allow)' },
] as const;

export interface AwsWeldCalcInput {
  readonly pattern: WeldPatternKind;
  readonly electrode: AwsWeldElectrodeId;
  readonly widthMM: number;
  readonly heightMM: number;
  readonly legSizeMM: number;
  readonly shearLoadFyN: number;
  readonly eccentricityXMM: number;
  readonly outOfPlaneArmZMM: number;
}

export interface WeldSvgSegment {
  readonly id: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly critical: boolean;
}

export interface WeldSvgDiagramModel {
  readonly width: number;
  readonly height: number;
  readonly segments: readonly WeldSvgSegment[];
  readonly centroidX: number;
  readonly centroidY: number;
  readonly hotX: number;
  readonly hotY: number;
  readonly loadX: number;
  readonly loadY: number;
}

export function buildWeldPatternSegments(
  pattern: WeldPatternKind,
  widthMM: number,
  heightMM: number,
): readonly WeldLineSegmentSpec[] {
  const w = Math.max(10, widthMM);
  const h = Math.max(10, heightMM);
  if (pattern === 'box') return buildBoxWeldPattern(w, h);
  if (pattern === 'parallel') return buildParallelWeldPattern(w, h);
  return buildCChannelWeldPattern(w, h);
}

export function runAwsWeldGroupCalculation(input: AwsWeldCalcInput): FilletWeldGroupResult {
  const segments = buildWeldPatternSegments(input.pattern, input.widthMM, input.heightMM);
  return analyzeFilletWeldGroup({
    segments,
    legSizeMM: Math.max(2, input.legSizeMM),
    electrode: input.electrode,
    appliedForceN: [0, -Math.max(100, input.shearLoadFyN), 0],
    applicationPointMM: [input.eccentricityXMM, 0, input.outOfPlaneArmZMM],
    targetAwsSafetyFactor: 1.0,
  });
}

export function getAwsElectrodeMeta(id: AwsWeldElectrodeId) {
  return AWS_WELD_ELECTRODES[id];
}

export function buildWeldHotspotSvgModel(
  result: FilletWeldGroupResult,
  loadPointX: number,
  width = 260,
  height = 128,
): WeldSvgDiagramModel {
  const pad = 20;
  let minX = Math.min(result.section.centroidMM[0], result.criticalPointMM[0], loadPointX);
  let maxX = Math.max(result.section.centroidMM[0], result.criticalPointMM[0], loadPointX);
  let minY = Math.min(result.section.centroidMM[1], result.criticalPointMM[1], 0);
  let maxY = Math.max(result.section.centroidMM[1], result.criticalPointMM[1], 0);

  for (const s of result.segments) {
    minX = Math.min(minX, s.startMM[0], s.endMM[0]);
    maxX = Math.max(maxX, s.startMM[0], s.endMM[0]);
    minY = Math.min(minY, s.startMM[1], s.endMM[1]);
    maxY = Math.max(maxY, s.startMM[1], s.endMM[1]);
  }

  const spanX = Math.max(20, maxX - minX);
  const spanY = Math.max(20, maxY - minY);
  const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
  const ox = (width - spanX * scale) * 0.5 - minX * scale;
  const oy = (height + spanY * scale) * 0.5 + minY * scale;

  const mapPt = (x: number, y: number): readonly [number, number] => [
    Number((x * scale + ox).toFixed(1)),
    Number((oy - y * scale).toFixed(1)),
  ];

  const segments: WeldSvgSegment[] = result.segments.map(s => {
    const [x1, y1] = mapPt(s.startMM[0], s.startMM[1]);
    const [x2, y2] = mapPt(s.endMM[0], s.endMM[1]);
    return {
      id: s.id,
      x1,
      y1,
      x2,
      y2,
      critical: s.id === result.criticalSegmentId,
    };
  });

  const [centroidX, centroidY] = mapPt(result.section.centroidMM[0], result.section.centroidMM[1]);
  const [hotX, hotY] = mapPt(result.criticalPointMM[0], result.criticalPointMM[1]);
  const [loadX, loadY] = mapPt(loadPointX, 0);

  return { width, height, segments, centroidX, centroidY, hotX, hotY, loadX, loadY };
}
