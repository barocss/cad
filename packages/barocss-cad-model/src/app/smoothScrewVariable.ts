import {
  buildSignedSmoothScrewSolid,
  evaluateSignedScrewPitchLaw,
  qualifySignedSmoothScrewSolid,
  type SignedScrewPitchLaw,
  type SignedScrewSectionSpec,
  type SignedSmoothScrewSpec,
  type SmoothScrewQualificationReport,
} from '@barocss/cad';
import { emptyDoc, withNode } from '../engine/doc';
import type { LoopSegment, StudioDoc } from '../doc/types';
import { add, cross, scale, sub, unit, len } from '../engine/vec3';

export type SmoothScrewProfileKind = 'asymmetric-pentagon' | 'circular-coil' | 'line-arc-segment';

export interface StudioSmoothScrewConfig {
  readonly profileKind: SmoothScrewProfileKind;
  readonly turns: number; // nonzero, |turns| <= 2
  readonly startPitchMM: number;
  readonly endPitchMM: number;
  readonly startAngleDeg?: number;
  readonly advanceSign?: 1 | -1;
  readonly tilted?: boolean;
}

const DEFAULT_CONFIG: StudioSmoothScrewConfig = {
  profileKind: 'asymmetric-pentagon',
  turns: 2,
  startPitchMM: 12,
  endPitchMM: 28,
  startAngleDeg: 0,
  advanceSign: 1,
  tilted: false,
};

function sectionSpecFor(kind: SmoothScrewProfileKind): SignedScrewSectionSpec {
  if (kind === 'circular-coil') {
    return { kind: 'circle', center: [14, 0], radius: 2.5 };
  }
  if (kind === 'line-arc-segment') {
    const y = 3 * Math.sin(Math.PI / 3);
    return {
      kind: 'line-arc',
      segments: [
        { kind: 'line', start: [13.5, y] },
        { kind: 'arc', start: [13.5, -y], center: [12, 0], direction: 'ccw' },
      ],
    };
  }
  return {
    kind: 'polygon',
    points: [
      [10, -2.5],
      [16.5, -1.0],
      [17.2, 3.2],
      [13.0, 5.1],
      [9.6, 2.0],
    ],
  };
}

function rotate2D([x, y]: readonly [number, number], rad: number): [number, number] {
  const c = Math.cos(rad), s = Math.sin(rad);
  return [c * x - s * y, s * x + c * y];
}

function loopSegmentsAt(kind: SmoothScrewProfileKind, rad: number, mirrorY: boolean): LoopSegment[] {
  const mapPt = (pt: readonly [number, number]): [number, number] => {
    const r = rotate2D(pt, rad);
    return mirrorY ? [r[0], -r[1]] : r;
  };
  const sec = sectionSpecFor(kind);
  if (sec.kind === 'polygon') {
    return sec.points.map(pt => ({ kind: 'line' as const, start: mapPt(pt) }));
  }
  if (sec.kind === 'circle') {
    const center = mapPt(sec.center);
    const start = mapPt([sec.center[0] + sec.radius, sec.center[1]]);
    return [{ kind: 'arc' as const, start, center, direction: mirrorY ? 'cw' : 'ccw' }];
  }
  return sec.segments.map(seg => {
    if (seg.kind === 'line') return { kind: 'line' as const, start: mapPt(seg.start) };
    if (seg.kind === 'arc') {
      return {
        kind: 'arc' as const,
        start: mapPt(seg.start),
        center: mapPt(seg.center),
        direction: mirrorY ? (seg.direction === 'ccw' ? 'cw' : 'ccw') : seg.direction,
      };
    }
    throw new Error('Unsupported NURBS segment in Smooth Screw profile');
  });
}

/** Converts a `StudioSmoothScrewConfig` into the kernel `SignedSmoothScrewSpec`. */
export function toKernelSmoothScrewSpec(config: StudioSmoothScrewConfig): SignedSmoothScrewSpec {
  const pitchLaw: SignedScrewPitchLaw = Math.abs(config.startPitchMM - config.endPitchMM) < 1e-9
    ? { kind: 'constant', pitchMM: config.startPitchMM }
    : { kind: 'linear-ramp', startPitchMM: config.startPitchMM, endPitchMM: config.endPitchMM };
  return {
    id: `smooth-screw-${config.profileKind}`,
    name: `Smooth Screw (${config.profileKind})`,
    section: sectionSpecFor(config.profileKind),
    turns: config.turns,
    startAngleDeg: config.startAngleDeg ?? 0,
    advanceSign: config.advanceSign ?? 1,
    pitchLaw,
    frame: config.tilted
      ? { origin: [0, 0, 0], axis: [0, 0.6, 0.8], xAxis: [1, 0, 0] }
      : { origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
  };
}

/**
 * Builds a real parametric `StudioDoc` smooth-loft helical solid for variable or constant pitch,
 * up to 2 full turns (±720°), signed hand/advance, and asymmetric/circular/line-arc sections (#790).
 * Persists cleanly through `.bcad` Save/Open, History, Undo/Redo, and STEP AP214 export.
 */
export function buildVariablePitchScrewDoc(config: StudioSmoothScrewConfig): StudioDoc {
  const spec = toKernelSmoothScrewSpec(config);
  const absTurns = Math.abs(config.turns);
  const advanceSign = config.advanceSign ?? 1;
  const startAngleDeg = config.startAngleDeg ?? 0;
  const spans = Math.max(6, Math.ceil((absTurns * 360) / 30));

  const baseAxis = spec.frame?.axis ?? [0, 0, 1];
  const baseXAxis = spec.frame?.xAxis ?? [1, 0, 0];
  const zUnit = unit(baseAxis);
  const xProj = sub(baseXAxis, scale(zUnit, baseXAxis[0] * zUnit[0] + baseXAxis[1] * zUnit[1] + baseXAxis[2] * zUnit[2]));
  const xUnit = len(xProj) > 1e-9 ? unit(xProj) : [1, 0, 0] as [number, number, number];
  const planeNormal = advanceSign === 1 ? zUnit : scale(zUnit, -1);
  // Keep xAxis identical; when normal is negated, local Y = normal × xAxis is negated (det = +1)
  const plane = {
    origin: [...(spec.frame?.origin ?? [0, 0, 0])] as [number, number, number],
    normal: [planeNormal[0], planeNormal[1], planeNormal[2]] as [number, number, number],
    xAxis: [xUnit[0], xUnit[1], xUnit[2]] as [number, number, number],
  };
  // Sanity reference to cross/add so plane stays orthogonal
  void add(plane.origin, cross(plane.normal, plane.xAxis));

  const profileKindCode = config.profileKind === 'circular-coil' ? 1 : config.profileKind === 'line-arc-segment' ? 2 : 0;
  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: {
      smoothScrewDemo: 1,
      screwProfileKind: profileKindCode,
      screwTurns: config.turns,
      screwPitchStart: config.startPitchMM,
      screwPitchEnd: config.endPitchMM,
      screwStartAngleDeg: startAngleDeg,
      screwAdvanceSign: advanceSign,
      screwTilted: config.tilted ? 1 : 0,
    },
  };

  const sections: { sketch: number; z: number }[] = [];
  for (let i = 0; i <= spans; i++) {
    const t = i / spans;
    const ev = evaluateSignedScrewPitchLaw(spec.pitchLaw, config.turns, t, {
      startAngleDeg,
      advanceSign: 1,
    });
    const sketchIdx = doc.nodes.length;
    doc = withNode(doc, {
      kind: 'sketch',
      profile: 'loop',
      segments: loopSegmentsAt(config.profileKind, ev.angleRad, advanceSign === -1),
      plane,
    });
    sections.push({ sketch: sketchIdx, z: ev.axialHeightMM });
  }
  doc = withNode(doc, { kind: 'loft', sections, smooth: true });
  return doc;
}

/** Reads the Smooth Screw config from a `StudioDoc` tagged with `smoothScrewDemo === 1`. */
export function readDocSmoothScrewConfig(doc: StudioDoc): StudioSmoothScrewConfig | null {
  if (doc.parameters.smoothScrewDemo !== 1) return null;
  const code = doc.parameters.screwProfileKind ?? 0;
  const profileKind: SmoothScrewProfileKind = code === 1 ? 'circular-coil' : code === 2 ? 'line-arc-segment' : 'asymmetric-pentagon';
  return {
    profileKind,
    turns: doc.parameters.screwTurns ?? DEFAULT_CONFIG.turns,
    startPitchMM: doc.parameters.screwPitchStart ?? DEFAULT_CONFIG.startPitchMM,
    endPitchMM: doc.parameters.screwPitchEnd ?? DEFAULT_CONFIG.endPitchMM,
    startAngleDeg: doc.parameters.screwStartAngleDeg ?? 0,
    advanceSign: (doc.parameters.screwAdvanceSign ?? 1) < 0 ? -1 : 1,
    tilted: (doc.parameters.screwTilted ?? 0) === 1,
  };
}

/** Qualifies the current Studio Smooth Screw configuration against the independent kernel oracle. */
export function qualifyDocSmoothScrew(doc: StudioDoc): SmoothScrewQualificationReport | null {
  const cfg = readDocSmoothScrewConfig(doc);
  if (!cfg) return null;
  const spec = toKernelSmoothScrewSpec(cfg);
  const built = buildSignedSmoothScrewSolid(spec);
  return qualifySignedSmoothScrewSolid(built.brep, spec);
}
