/**
 * Hole-Pattern Replicate & Smart Fasteners Mate Generator (`#4416` / `ASM-13`).
 *
 * Scans B-Rep solids for homogeneous cylindrical hole faces matching a seed hole's
 * radius, depth, axis direction, and coplanar entry plane, and generates deterministic
 * `concentric` + `coincident` mate pairs to replicate fasteners or subcomponents across the pattern.
 */
import type { Brep, BrepFace } from '../brep/brep-core.js';
import type { Point } from '../types.js';
import type { AssemblyMate, CoincidentMateSpec, ConcentricMateSpec } from './types.js';

export interface CylindricalHoleCandidate {
  readonly occurrenceId: string;
  readonly faceName: string;
  readonly radiusMM: number;
  readonly depthMM: number;
  readonly axis: Point;
  readonly entryCenterMM: Point;
  readonly entryPlaneOffsetMM: number;
}

export interface HolePatternMatchOptions {
  /** Radius tolerance in mm (default: 0.05 mm). */
  readonly radiusTolMM?: number;
  /** Depth tolerance in mm (default: 0.5 mm; set `Infinity` to ignore depth). */
  readonly depthTolMM?: number;
  /** Entry plane coplanarity tolerance in mm (default: 0.1 mm). */
  readonly planeTolMM?: number;
  /** Axis parallel cosine threshold (default: 0.999). */
  readonly axisMinCos?: number;
  /** Exclude the seed hole itself from matches (default: false). */
  readonly excludeSeed?: boolean;
}

export interface SmartFastenerSeedSpec {
  /** Fastener instance ID prefix (instances will be named `${fastenerIdPrefix}_${i}`). */
  readonly fastenerIdPrefix: string;
  /** Cylindrical shank/axis face name on the fastener B-Rep. */
  readonly fastenerCylFace: string;
  /** Under-head seating planar face name on the fastener B-Rep. */
  readonly fastenerSeatFace: string;
  /** Planar entry face name on the target plate where the fastener head seats. */
  readonly targetEntryFace: string;
}

export interface GeneratedSmartFastenerPlacement {
  readonly fastenerInstanceId: string;
  readonly hole: CylindricalHoleCandidate;
  readonly concentricMate: ConcentricMateSpec;
  readonly coincidentMate: CoincidentMateSpec;
  readonly mates: readonly [ConcentricMateSpec, CoincidentMateSpec];
}

function dot3(a: Point, b: Point): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize3(v: Point): Point {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!(l > 1e-12)) return [0, 0, 1];
  return [v[0] / l, v[1] / l, v[2] / l];
}

function collectFaceVertexPoints(brep: Brep, face: BrepFace): Point[] {
  const loopSet = new Set(face.loops);
  const edgeIds = new Set<string>();
  for (const ce of brep.coedges) {
    if (loopSet.has(ce.loop)) edgeIds.add(ce.edge);
  }
  const vertIds = new Set<string>();
  for (const e of brep.edges) {
    if (edgeIds.has(e.id)) {
      vertIds.add(e.vertices[0]);
      vertIds.add(e.vertices[1]);
    }
  }
  const pts: Point[] = [];
  for (const v of brep.vertices) {
    if (vertIds.has(v.id)) pts.push(v.point);
  }
  return pts;
}

/**
 * Extract all cylindrical hole faces from a B-Rep solid using exact analytic cylinder descriptors.
 */
export function extractCylindricalHolesFromBrep(
  brep: Brep,
  occurrenceId = 'base',
): readonly CylindricalHoleCandidate[] {
  const holes: CylindricalHoleCandidate[] = [];
  for (const f of brep.faces) {
    if (f.analytic?.kind !== 'cylinder') continue;
    // Internal cylindrical hole faces typically have inward-facing normal (`sense === 'reversed'` or concave),
    // but we also accept any analytic cylinder with finite radius and positive axial span.
    const cyl = f.analytic;
    const radiusMM = cyl.radius;
    if (!(Number.isFinite(radiusMM) && radiusMM > 1e-6)) continue;
    const axis = normalize3(cyl.axis);
    const pts = collectFaceVertexPoints(brep, f);
    if (pts.length === 0) continue;
    let minT = Infinity;
    let maxT = -Infinity;
    for (const p of pts) {
      const t = dot3([p[0] - cyl.origin[0], p[1] - cyl.origin[1], p[2] - cyl.origin[2]], axis);
      if (t < minT) minT = t;
      if (t > maxT) maxT = t;
    }
    const depthMM = maxT - minT;
    if (!(Number.isFinite(depthMM) && depthMM > 1e-6)) continue;
    const entryCenterMM: Point = [
      cyl.origin[0] + axis[0] * maxT,
      cyl.origin[1] + axis[1] * maxT,
      cyl.origin[2] + axis[2] * maxT,
    ];
    const entryPlaneOffsetMM = dot3(entryCenterMM, axis);
    // Deduplicate coaxial split-cylinder faces (e.g. two 180-deg half-cylinder faces forming one physical hole).
    const isDuplicateHole = holes.some(existing => {
      if (Math.abs(existing.radiusMM - radiusMM) > 1e-3) return false;
      if (Math.abs(dot3(existing.axis, axis)) < 0.999) return false;
      const dx = entryCenterMM[0] - existing.entryCenterMM[0];
      const dy = entryCenterMM[1] - existing.entryCenterMM[1];
      const dz = entryCenterMM[2] - existing.entryCenterMM[2];
      const along = dx * axis[0] + dy * axis[1] + dz * axis[2];
      const perpSq = dx * dx + dy * dy + dz * dz - along * along;
      return perpSq <= 1e-4 && Math.abs(along) <= Math.max(depthMM, existing.depthMM) + 1e-2;
    });
    if (isDuplicateHole) continue;
    holes.push(
      Object.freeze({
        occurrenceId,
        faceName: f.name ?? f.id,
        radiusMM,
        depthMM,
        axis,
        entryCenterMM,
        entryPlaneOffsetMM,
      }),
    );
  }
  return Object.freeze(holes);
}

/**
 * Match all homogeneous cylindrical holes across one or more target B-Reps that share
 * the seed hole's radius, depth, axis direction, and entry plane.
 */
export function matchHolePatternForReplicate(
  seedHole: CylindricalHoleCandidate,
  targets: readonly { readonly occurrenceId: string; readonly brep: Brep }[],
  options: HolePatternMatchOptions = {},
): readonly CylindricalHoleCandidate[] {
  const radiusTolMM = options.radiusTolMM ?? 0.05;
  const depthTolMM = options.depthTolMM ?? 0.5;
  const planeTolMM = options.planeTolMM ?? 0.1;
  const axisMinCos = options.axisMinCos ?? 0.999;
  const seedAxis = normalize3(seedHole.axis);

  const matched: CylindricalHoleCandidate[] = [];
  for (const target of targets) {
    const candidates = extractCylindricalHolesFromBrep(target.brep, target.occurrenceId);
    for (const cand of candidates) {
      if (
        options.excludeSeed &&
        cand.occurrenceId === seedHole.occurrenceId &&
        cand.faceName === seedHole.faceName
      ) {
        continue;
      }
      if (Math.abs(cand.radiusMM - seedHole.radiusMM) > radiusTolMM) continue;
      if (Math.abs(cand.depthMM - seedHole.depthMM) > depthTolMM) continue;
      const cosAngle = Math.abs(dot3(cand.axis, seedAxis));
      if (cosAngle < axisMinCos) continue;
      const candPlaneOffset = dot3(cand.entryCenterMM, seedAxis);
      const seedPlaneOffset = dot3(seedHole.entryCenterMM, seedAxis);
      if (Math.abs(candPlaneOffset - seedPlaneOffset) > planeTolMM) continue;
      matched.push(cand);
    }
  }
  return Object.freeze(matched);
}

/**
 * Generate deterministic `concentric` + `coincident` mate pairs to replicate a smart fastener
 * across all matched cylindrical holes.
 */
export function generateSmartFastenerMates(
  spec: SmartFastenerSeedSpec,
  matchedHoles: readonly CylindricalHoleCandidate[],
): readonly GeneratedSmartFastenerPlacement[] {
  return Object.freeze(
    matchedHoles.map((hole, idx) => {
      const fastenerInstanceId = `${spec.fastenerIdPrefix}_${idx + 1}`;
      const concentricMate: ConcentricMateSpec = Object.freeze({
        id: `${fastenerInstanceId}__concentric`,
        kind: 'concentric',
        targetA: { part: hole.occurrenceId, face: hole.faceName },
        targetB: { part: fastenerInstanceId, face: spec.fastenerCylFace },
        orientation: 'aligned',
      });
      const coincidentMate: CoincidentMateSpec = Object.freeze({
        id: `${fastenerInstanceId}__coincident`,
        kind: 'coincident',
        targetA: { part: hole.occurrenceId, face: spec.targetEntryFace },
        targetB: { part: fastenerInstanceId, face: spec.fastenerSeatFace },
        orientation: 'opposed',
      });
      return Object.freeze({
        fastenerInstanceId,
        hole,
        concentricMate,
        coincidentMate,
        mates: Object.freeze([concentricMate, coincidentMate] as const),
      });
    }),
  );
}

/** Flatten generated smart-fastener mate placements into a plain `AssemblyMate[]` list. */
export function flattenSmartFastenerMates(
  placements: readonly GeneratedSmartFastenerPlacement[],
): readonly AssemblyMate[] {
  const out: AssemblyMate[] = [];
  for (const p of placements) {
    out.push(p.concentricMate, p.coincidentMate);
  }
  return Object.freeze(out);
}
