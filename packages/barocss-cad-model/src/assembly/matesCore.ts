import type { StudioDoc } from '../doc/types';
import type { FlexibleSolveOutput, FlexibleTermInput } from './flexibleCore';
import type { JointTree } from '../robot/joints';
// Assembly mates: an instance placed by relating its faces to faces of parts already placed. Each mate
// names a face that stays (`a`, on the base part or another instance) and a face on the instance it
// moves (`b`). The solve is analytic and exact for these rigid cases: the directions the mates demand
// (face normals, cylinder axes) fix the rotation — one direction by the smallest turn from where the part
// stands, two by the frame they span — and the positions they demand are linear in the move, solved for the
// smallest move from where it stands. A mate that disagrees with the ones before it is refused with the
// reason; nothing is fitted or iterated, so a solved assembly stays put when it is solved again.
import { connectorOf, validateBallOptions, validateFastenedOptions, validateUniversalOptions, validateCylindricalOptions, validatePathOptions, validateSlotOptions, validateGearOptions, validateRackPinionOptions, validateScrewOptions } from './connectors';
import { computeFreeSlideBasis, isLinkMateKind, isRackFace, localFaceFrame, resolveScrewTerm, captureLinkHome as captureLinkHomeImpl, prepareCouplingEdit, solveLinkCouplings, solveMechanicalLinkDrag as solveMechanicalLinkDragImpl, type DrivenRotRecord } from './mechanicalLinks';
import { reconcileClosedLoopSubgraphs } from './closedLoopDocSolver';
import { isRefusal, refusal } from '../engine/refusal';
import type { PartInstance } from '../doc/types';
import { hostOf, occurrenceProblem, splitPart } from '../doc/occurrencePath';
import { isFlexibleInstance, linkOfPart } from '../engine/instanceRigidity';
import { dot, cross, add, sub, len, matTranspose as transpose } from '../engine/vec3';
import { axisAngle, clean, DEG, eulerOf, matMul, rotationMatrix, type Mat3 } from '../engine/placement';
import { arcSegmentFromCircle, evaluatePathAtArcLength, projectPointOntoSegments, segmentsLength, transformCurveSegment, type CurveSegment, type PathProjection, type PathSample } from './pathCurve';
export type { CurveSegment, PathProjection, PathSample };
export { prepareCouplingEdit };

// (R7.3c, conventions §10.2: the one Vec3, engine/vec3's.)
import type { Vec3 } from '../engine/vec3';
export type { Vec3 };
import type { Mate, MateKind, MateRef } from '../doc/domainTypes';
export type { Mate, MateKind, MateRef, PathOrientation, ScrewHand } from '../doc/domainTypes';

/**
 * A face's (or an edge's) exact geometry in its part's own coordinates. O24 (c): besides flat and round faces, a
 * sphere (its centre), a cone (its apex, the axis toward its base, the half-angle in radians), a straight edge (its
 * start, its direction, its length), a circular edge (its centre, its normal, its radius; an arc's ends), a general
 * piecewise/NURBS curve, and a straight or circular-arc slot. A flat face's `centre` is its area centroid; a round
 * face's, cone's or slot's `span` its extent along the axis from `point`.
 */
export type MateFace =
  | { kind: 'plane'; point: Vec3; normal: Vec3; centre?: Vec3; /** Derived connector X for fastened only; never stored as a reference. */ x?: Vec3 }
  | { kind: 'cylinder'; point: Vec3; axis: Vec3; radius: number; outer: boolean; span?: [number, number] }
  | { kind: 'sphere'; point: Vec3; radius: number; outer: boolean }
  | { kind: 'cone'; point: Vec3; axis: Vec3; half: number; outer: boolean; span?: [number, number] }
  | { kind: 'line'; point: Vec3; axis: Vec3; length: number }
  | { kind: 'circle'; point: Vec3; axis: Vec3; radius: number; ends?: [Vec3, Vec3] }
  | { kind: 'curve'; point: Vec3; segments: CurveSegment[]; closed?: boolean; length: number }
  | {
      kind: 'slot';
      slotKind: 'straight' | 'arc';
      point: Vec3;
      end: Vec3;
      axis: Vec3;
      radius: number;
      length: number;
      center?: Vec3;
      arcRadius?: number;
      sweep?: number;
      span?: [number, number];
    };
export type FaceTable = Record<string, MateFace>;

export const BASE = 'base';
export const KIND_LABEL: Record<MateKind, string> = { coincident: 'Coincident', concentric: 'Concentric', distance: 'Distance', angle: 'Angle', tangent: 'Tangent', lock: 'Lock', cam: 'Cam', fastened: 'Fastened', ball: 'Ball', universal: 'Universal', cylindrical: 'Cylindrical', path: 'Path', slot: 'Slot', gear: 'Gear', 'rack-pinion': 'Rack and Pinion', screw: 'Screw' };
export const mateLabel = (mate: Mate, index: number) => `${KIND_LABEL[mate.kind]} ${index + 1}`;

/** A face or edge with an axis (a round face, a cone, a circular or straight edge): concentric reads its line. */
const axial = (f: MateFace) => f.kind === 'cylinder' || f.kind === 'cone' || f.kind === 'circle' || f.kind === 'line';
/** Whether a face/edge can serve as the fixed curve on part A of a Path Mate. */
const isPathTarget = (f: MateFace) => f.kind === 'line' || f.kind === 'circle' || f.kind === 'curve' || f.kind === 'slot';
/** Whether a face/edge can serve as the fixed straight or arc slot on part A of a Slot Mate. */
const isSlotTarget = (f: MateFace) => f.kind === 'slot' || f.kind === 'line' || (f.kind === 'circle' && !!f.ends);

/** Extract exact piecewise curve segments from a path- or slot-compatible `MateFace`. */
export function mateCurveSegments(f: MateFace): CurveSegment[] | null {
  if (f.kind === 'line') return [{ kind: 'line', start: [...f.point], end: add(f.point, mul(f.axis, f.length)) }];
  if (f.kind === 'circle') return [arcSegmentFromCircle(f.point, f.axis, f.radius, f.ends)];
  if (f.kind === 'curve') return f.segments;
  if (f.kind === 'slot') {
    if (f.slotKind === 'arc' && f.center && f.arcRadius !== undefined && f.sweep !== undefined) {
      return [{ kind: 'arc', center: [...f.center], axis: unit(f.axis), radius: f.arcRadius, start: [...f.point], end: [...f.end], sweep: f.sweep }];
    }
    return [{ kind: 'line', start: [...f.point], end: [...f.end] }];
  }
  return null;
}

/** Exact total arc-length (mm) of a path- or slot-compatible `MateFace`, or null. */
export function pathLengthOf(f: MateFace | undefined): number | null {
  if (!f) return null;
  if (f.kind === 'line' || f.kind === 'curve' || f.kind === 'slot') return f.length;
  if (f.kind === 'circle') {
    const segs = mateCurveSegments(f);
    return segs ? segmentsLength(segs) : null;
  }
  return null;
}

/** Which mates a pair of faces admits. */
export function kindsFor(a: MateFace, b: MateFace): MateKind[] {
  const out: MateKind[] = [];
  if (a.kind === 'plane' && b.kind === 'plane') out.push('coincident', 'distance', 'angle');
  else if (a.kind === 'cylinder' && b.kind === 'cylinder') out.push('concentric', 'tangent');
  else if (a.kind === 'line' && b.kind === 'line') out.push('coincident', 'concentric');
  else if (axial(a) && axial(b) || a.kind === 'sphere' && b.kind === 'sphere') out.push('concentric');
  else if (a.kind === 'plane' && b.kind === 'line' || a.kind === 'line' && b.kind === 'plane') out.push('coincident');
  else if (a.kind === 'plane' && (b.kind === 'cylinder' || b.kind === 'sphere') || (a.kind === 'cylinder' || a.kind === 'sphere') && b.kind === 'plane') out.push('tangent');
  if (b.kind === 'plane' && a.kind !== 'curve' && a.kind !== 'slot') out.push('cam');
  if (isSlotTarget(a) && axial(b)) out.push('slot');
  if (isPathTarget(a)) out.push('path');
  return out;
}

const axialFace = (f: MateFace): MateFace => f.kind === 'cone' || f.kind === 'circle' || f.kind === 'line' ? { kind: 'cylinder', point: f.point, axis: f.axis, radius: 0, outer: true } : f;

function acrossDir(z: Vec3): Vec3 {
  const p: Vec3 = Math.abs(z[0]) < 1 - 1e-12 ? [1, 0, 0] : [0, 1, 0];
  return unit(sub(p, mul(z, dot(p, z))));
}

/** Resolve the moving part's reference frame for a Path Mate (uses explicit connector when set, else default frame). */
function pathMovingFrame(ref: MateRef, face: MateFace): Extract<MateFace, { kind: 'plane' }> {
  if (ref.at !== undefined) {
    const frame = connectorOf(face, { at: ref.at, name: ref.face });
    return { kind: 'plane', point: frame.point, normal: frame.normal, x: frame.x };
  }
  try {
    const frame = connectorOf(face, { at: {}, name: ref.face });
    return { kind: 'plane', point: frame.point, normal: frame.normal, x: frame.x };
  } catch (e) {
    if (isRefusal(e, 'CONNECTOR_UNAVAILABLE')) {
      if (face.kind === 'plane') {
        const z = unit(face.normal);
        return { kind: 'plane', point: face.centre ?? face.point, normal: z, x: face.x ? unit(face.x) : acrossDir(z) };
      }
      if (face.kind === 'cylinder' || face.kind === 'cone') {
        const z = unit(face.axis);
        return { kind: 'plane', point: face.point, normal: z, x: acrossDir(z) };
      }
    }
    throw e;
  }
}

/**
 * A mate's two faces as the solver and the joint tree take them (O24 c): the kinds that read only a line become a
 * round face of radius 0 on it — concentric with a cone, a circular or a straight edge (a cone: its apex on its axis);
 * an edge on a face (coincident) a radius-0 round face tangent to it; two edges coincident, concentric. The mate's
 * kind is the one solved (`as`). Two spheres concentric and a sphere tangent to a face stay spheres.
 */
export function solvedFaces(kind: MateKind, a: MateFace, b: MateFace): { as: MateKind; a: MateFace; b: MateFace } {
  if (kind === 'concentric' || kind === 'gear' || kind === 'screw') return { as: kind, a: axialFace(a), b: axialFace(b) };
  if (kind === 'rack-pinion') return { as: kind, a: axialFace(a), b: b.kind === 'slot' ? { kind: 'line', point: b.point, axis: b.axis, length: b.length } : b };
  if (kind === 'coincident' && (a.kind === 'line' || b.kind === 'line')) return { as: a.kind === 'line' && b.kind === 'line' ? 'concentric' : 'tangent', a: axialFace(a), b: axialFace(b) };
  if (kind === 'slot') return { as: kind, a, b: axialFace(b) };
  return { as: kind, a, b };
}

/** Project connector frames to existing geometry rows. Universal reads a.Z and b.X, not both full frames. */
export function mateFacesOf(mate: Mate, faces: { a: MateFace; b: MateFace }): ReturnType<typeof solvedFaces> {
  validateFastenedOptions(mate.kind, mate);
  validateBallOptions(mate.kind, mate);
  validateUniversalOptions(mate.kind, mate);
  validateCylindricalOptions(mate.kind, mate);
  validatePathOptions(mate.kind, mate);
  validateSlotOptions(mate.kind, mate);
  validateGearOptions(mate.kind, mate, true);
  validateRackPinionOptions(mate.kind, mate, true);
  validateScrewOptions(mate.kind, mate, true);
  if ((mate.a.at || mate.b.at) && (mate.kind === 'cam' || mate.kind === 'lock')) throw refusal('CONNECTOR_KIND', 'Connectors support coincident, distance, angle, concentric and tangent mates.');
  if (mate.a.at && (mate.kind === 'path' || mate.kind === 'slot')) throw refusal('CONNECTOR_KIND', `A ${mate.kind} mate reads the curve or slot geometry on part A directly; place a connector on part B instead.`);
  if (mate.kind === 'path') return { as: 'path', a: faces.a, b: pathMovingFrame(mate.b, faces.b) };
  if (mate.kind === 'slot') {
    const bFace = mate.b.at !== undefined ? referenceFace(mate.b, faces.b, 'concentric', true) : axialFace(faces.b);
    return { as: 'slot', a: faces.a, b: bFace };
  }
  return solvedFaces(mate.kind, referenceFace(mate.a, faces.a, mate.kind), referenceFace(mate.b, faces.b, mate.kind, true));
}
function referenceFace(ref: MateRef, face: MateFace, kind: MateKind, moving = false): MateFace {
  if (ref.at === undefined && kind !== 'fastened' && kind !== 'ball' && kind !== 'universal' && kind !== 'cylindrical') return face;
  const frame = connectorOf(face, { at: ref.at === undefined ? {} : ref.at, name: ref.face });
  // Use the existing point rows and free twists; a ball never constrains connector X or Z.
  if (kind === 'ball') return { kind: 'sphere', point: frame.point, radius: 0, outer: true };
  // The two joint axes belong to opposite bodies: fixed connector Z and moving connector X.
  if (kind === 'universal') return { kind: 'plane', point: frame.point, normal: moving ? frame.x : frame.normal };
  if (kind === 'fastened') return { kind: 'plane', point: frame.point, normal: frame.normal, x: frame.x };
  if (kind === 'rack-pinion') {
    return moving
      ? { kind: 'line', point: frame.point, axis: frame.normal, length: 1 }
      : { kind: 'cylinder', point: frame.point, axis: frame.normal, radius: 0, outer: true };
  }
  return kind === 'concentric' || kind === 'tangent' || kind === 'cylindrical' || kind === 'gear' || kind === 'screw'
    ? { kind: 'cylinder', point: frame.point, axis: frame.normal, radius: 0, outer: true }
    : { kind: 'plane', point: frame.point, normal: frame.normal };
}
/** Admitted classic kinds for the selected reference options. Invalid connector data stays a typed refusal. */
export function mateKindsOf(refs: { a: MateRef; b: MateRef }, faces: { a: MateFace; b: MateFace }): MateKind[] {
  const { a, b } = refs, { a: fa, b: fb } = faces;
  if (a.at === undefined && b.at === undefined) return kindsFor(fa, fb);
  const out: MateKind[] = [];
  for (const kind of ['coincident', 'distance', 'angle', 'concentric', 'tangent'] as const) {
    const sf = mateFacesOf({ id: '', kind, a, b }, { a: fa, b: fb });
    if (kindsFor(sf.a, sf.b).includes(sf.as)) out.push(kind);
  }
  if (a.at === undefined && isSlotTarget(fa)) out.push('slot');
  if (a.at === undefined && isPathTarget(fa)) out.push('path');
  return out;
}

/** Project an instance's current pose onto a Path or Slot mate's world curve, returning clamped `(s, u, length)`. */
export function projectInstanceOnPathOrSlot(
  inst: PartInstance,
  mate: Mate,
  fixedLocal: MateFace,
  movingLocal: MateFace,
  fixedInst?: Pick<PartInstance, 'position' | 'rotation'> | null,
): PathProjection | null {
  if (mate.kind !== 'path' && mate.kind !== 'slot') return null;
  const fixedPlacement = fixedInst
    ? { R: rotationMatrix(fixedInst.rotation), t: [...fixedInst.position] as Vec3 }
    : { R: IDENTITY, t: [0, 0, 0] as Vec3 };
  const fixedWorld = placeFace(fixedLocal, fixedPlacement.R, fixedPlacement.t);
  const segs = mateCurveSegments(fixedWorld);
  if (!segs || !segs.length) return null;
  const sf = mateFacesOf(mate, { a: fixedLocal, b: movingLocal });
  const R = rotationMatrix(inst.rotation);
  const worldPt = add(apply(R, sf.b.point), inst.position as Vec3);
  return projectPointOntoSegments(segs, worldPt);
}

// ── Small exact vector and rotation helpers (row-major 3 × 3) ──
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const unit = (a: Vec3): Vec3 => mul(a, 1 / len(a));
const apply = (m: Mat3, v: Vec3): Vec3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** Columns c0, c1, c2 as a matrix, and a frame's transpose. */
const fromColumns = (c0: Vec3, c1: Vec3, c2: Vec3): Mat3 => [c0[0], c1[0], c2[0], c0[1], c1[1], c2[1], c0[2], c1[2], c2[2]];
/** The smallest rotation taking unit `from` onto unit `to`; a half turn about the perpendicular nearest +Z (else +X) when they are opposed. */
function turnOnto(from: Vec3, to: Vec3): Mat3 {
  const c = dot(from, to);
  if (c > 1 - 1e-15) return IDENTITY;
  if (c < -1 + 1e-12) {
    const pref: Vec3 = Math.abs(from[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    return axisAngle(unit(sub(pref, mul(from, dot(pref, from)))), Math.PI);
  }
  const k = cross(from, to), s = len(k);
  return axisAngle(mul(k, 1 / s), Math.atan2(s, c));
}



/** A face moved by a placement (R, t). */
function placeFace(f: MateFace, R: Mat3, t: Vec3): MateFace {
  if (f.kind === 'plane') return { kind: 'plane', point: add(apply(R, f.point), t), normal: apply(R, f.normal), ...(f.centre ? { centre: add(apply(R, f.centre), t) } : {}), ...(f.x ? { x: apply(R, f.x) } : {}) };
  if (f.kind === 'sphere') return { ...f, point: add(apply(R, f.point), t) };
  if (f.kind === 'circle') return { ...f, point: add(apply(R, f.point), t), axis: apply(R, f.axis), ...(f.ends ? { ends: [add(apply(R, f.ends[0]), t), add(apply(R, f.ends[1]), t)] as [Vec3, Vec3] } : {}) };
  if (f.kind === 'curve') return { ...f, point: add(apply(R, f.point), t), segments: f.segments.map(seg => transformCurveSegment(seg, R, t)) };
  if (f.kind === 'slot') return { ...f, point: add(apply(R, f.point), t), end: add(apply(R, f.end), t), axis: apply(R, f.axis), ...(f.center ? { center: add(apply(R, f.center), t) } : {}) };
  return { ...f, point: add(apply(R, f.point), t), axis: apply(R, f.axis) };
}

export interface Problem { mate: string; reason: string }
/** How a mate in a loop is refused (the rebuild report groups those mates into their loops, O10). */
export const LOOP_REASON = 'It closes a loop';
export interface Solved {
  /** The instances with every mated one placed (unchanged where a mate failed). */
  instances: PartInstance[];
  /** Mates that cannot be met, each with why. */
  problems: Problem[];
  /** A part's faces are still being read: nothing was solved. */
  pending: boolean;
  /**
   * What each mated instance can still do: free turns (0: its mates fix the rotation, 1: about one axis,
   * 2 or 3) and free slides (directions of travel, a slide round a round face included).
   */
  freedom: Record<string, Freedom>;
  /** Free slide basis vectors and single-DOF hinge rotation axis per mated instance, for filtering 3D gizmos. */
  freedomAxes?: Record<string, FreedomAxes>;
}
export interface Freedom { turns: number; slides: number }
export interface FreedomAxes { slideAxes: Vec3[]; turnAxis: Vec3 | null }

const DIR_TOL = 1e-9, POS_TOL = 1e-6;
const fmtNum = (v: number) => String(Math.round(v * 1000) / 1000);
const degBetween = (c: number) => Math.acos(Math.max(-1, Math.min(1, c))) / DEG;

/** Why a mate cannot be made from these two faces (or null). */
export function mateRefusal(mate: Mate, fa: MateFace | undefined, fb: MateFace | undefined): string | null {
  if (!fa || !fb) return 'One of its faces is no longer on the part (a feature was edited or removed).';
  let pair: ReturnType<typeof mateFacesOf>;
  try { pair = mateFacesOf(mate, { a: fa, b: fb }); } catch (e) { if (isRefusal(e)) return e.message; throw e; }
  if (mate.kind === 'fastened' || mate.kind === 'ball' || mate.kind === 'universal' || mate.kind === 'cylindrical') return null;
  if (mate.kind === 'path') {
    if (!isPathTarget(pair.a)) return 'Path mate needs a sketch curve, B-rep edge (line, arc, or spline), or slot on part A.';
    const lenA = pathLengthOf(pair.a);
    if (!(lenA !== null && lenA > 1e-7)) return 'Path curve must have positive length.';
    return null;
  }
  if (mate.kind === 'slot') {
    if (!isSlotTarget(pair.a)) return 'Slot mate needs a straight or arc slot (or bounded line/arc centerline) on part A.';
    if (pair.b.kind !== 'cylinder') return 'Slot mate needs a cylindrical pin, axis, or connector on part B.';
    const lenA = pathLengthOf(pair.a);
    if (!(lenA !== null && lenA > 1e-7)) return 'Slot centerline must have positive length.';
    if (pair.a.kind === 'slot' && pair.a.radius > 0 && pair.b.radius > pair.a.radius + POS_TOL) {
      return `Pin radius (${fmtNum(pair.b.radius)} mm) exceeds slot half-width (${fmtNum(pair.a.radius)} mm).`;
    }
    return null;
  }
  if (mate.kind === 'gear') {
    if (!axial(pair.a) || !axial(pair.b)) return 'Gear mate needs a cylindrical face, circular edge, cone, line, or mate connector on each gear.';
    return null;
  }
  if (mate.kind === 'rack-pinion') {
    if (!axial(pair.a)) return 'Rack-and-Pinion mate needs a rotary cylinder, circular edge, cone, line, or connector on the pinion (part A).';
    if (!isRackFace(pair.b)) return 'Rack-and-Pinion mate needs a linear edge, cylinder axis, slot, flat face, or connector on the rack (part B).';
    return null;
  }
  if (mate.kind === 'screw') {
    if (!axial(pair.a) || !axial(pair.b)) return 'Screw mate needs two cylindrical faces, circular edges, cones, lines, or mate connectors.';
    return null;
  }
  const kinds = kindsFor(pair.a, pair.b);
  if (!kinds.includes(pair.as)) return mate.kind === 'concentric' ? 'Concentric needs two round faces, cones or edges with an axis; or two spheres.'
    : mate.kind === 'tangent' ? 'Tangent needs a round face, and a flat or another round face; or a sphere and a flat face.' : mate.kind === 'cam' ? 'Cam needs a face of the cam (its lobe) and the follower\'s flat face.'
    : mate.kind === 'coincident' ? 'Coincident needs two flat faces, a straight edge and a flat face, or two straight edges.' : `${KIND_LABEL[mate.kind]} needs two flat faces.`;
  if (mate.kind === 'distance' && !Number.isFinite(mate.distance ?? NaN)) return 'Enter a distance.';
  if (mate.kind === 'angle' && !(Number.isFinite(mate.angle ?? NaN) && mate.angle! >= 0 && mate.angle! <= 180)) return 'Enter an angle from 0° to 180°.';
  return null;
}

/**
 * Places every instance its mates move. `tables(part)` gives a part's faces in its own coordinates
 * (undefined while they are being read). Instances are solved after the parts they are mated to; the base
 * part, grounded instances and instances no mate moves keep where they are. Given the placements `before` a
 * change, a part whose first mate's part moved while it stayed is carried along with it first, so it keeps
 * its place relative to that part in the directions its mates leave free.
 */

export interface MatesFlexDeps {
  isFlexibleChildPart: (inst: PartInstance, part: string) => boolean;
  reposeFlexibleFace: (inst: PartInstance, part: string, faceAtQ0: MateFace, q: Readonly<Record<string, number>> | undefined) => MateFace;
  unposeFlexibleFace: (inst: PartInstance, part: string, face: MateFace) => MateFace;
  subassemblyTreeOf: (sub: StudioDoc) => JointTree | null;
  solveFlexibleOccurrenceMates: (params: {
    inst: PartInstance;
    R: Mat3;
    t: Vec3;
    baseTerms: readonly FlexibleTermInput[];
    childTerms: readonly FlexibleTermInput[];
    allowHostFreeDof: boolean;
    partName: string;
  }) => FlexibleSolveOutput;
}

export function createMatesSolver({ isFlexibleChildPart, reposeFlexibleFace, unposeFlexibleFace, subassemblyTreeOf, solveFlexibleOccurrenceMates }: MatesFlexDeps) {
  function solveAssembly(instances: readonly PartInstance[], mates: readonly Mate[], tables: (part: string) => FaceTable | undefined, before?: readonly PartInstance[]): Solved {
    const problems: Problem[] = [];
    const byId = new Map(instances.map(i => [i.id, i]));
    const name = (part: string) => part === BASE ? 'the base part' : part.includes('/') ? part : byId.get(part)?.name ?? part;
    const host = hostOf;
    // Static checks: both parts present and different, the moving one free, both faces there and suited.
    // (`faces`: each mate's two faces as solved — an edge or a cone as a radius-0 round face, solvedFaces.)
    const valid: Mate[] = [], linkCandidates: Mate[] = [], faces = new Map<string, ReturnType<typeof solvedFaces>>(), unposedFaces = new Map<string, ReturnType<typeof solvedFaces>>();
    for (const m of mates) {
      if (m.a.part !== BASE && !byId.has(host(m.a.part)) || !byId.has(host(m.b.part)) && m.b.part !== BASE) { problems.push({ mate: m.id, reason: 'One of its parts was removed.' }); continue; }
      // (A part inside a sub-assembly: named by its path, so a path that leads nowhere now is said, never re-aimed.)
      let lost: string | null = null;
      for (const r of [m.a, m.b]) {
        const why = r.part.includes('/') ? occurrenceProblem(byId.get(host(r.part))!.doc, host(r.part), splitPart(r.part).path) : null;
        if (why) { lost = `Part "${r.part}": ${why}.`; break; }
      }
      if (lost) { problems.push({ mate: m.id, reason: lost }); continue; }
      if (host(m.a.part) === host(m.b.part)) { problems.push({ mate: m.id, reason: 'Both faces are on the same part.' }); continue; }
      if (isLinkMateKind(m.kind) && (m.a.part === BASE || byId.get(host(m.a.part))?.grounded)) {
        problems.push({ mate: m.id, reason: `${name(host(m.a.part))} is fixed, so this ${m.kind} mate cannot drive it.` }); continue;
      }
      const instA = m.a.part === BASE ? undefined : byId.get(host(m.a.part));
      const instB = byId.get(host(m.b.part));
      if (m.b.part === BASE || (instB?.grounded && !isFlexibleChildPart(instB, m.b.part))) { problems.push({ mate: m.id, reason: `${name(host(m.b.part))} is fixed, so this mate cannot move it.` }); continue; }
      if ((m.a.at !== undefined || m.b.at !== undefined) && (m.kind === 'lock' || m.kind === 'cam')) { problems.push({ mate: m.id, reason: '[CONNECTOR_KIND] A cam or lock mate cannot carry connectors.' }); continue; }
      if (m.kind === 'lock') { if (m.rel) valid.push(m); else problems.push({ mate: m.id, reason: 'It has no placement to keep.' }); continue; }
      const ta = tables(m.a.part), tb = tables(m.b.part);
      if (!ta || !tb) return { instances: [...instances], problems: [], pending: true, freedom: {} };
      const why = mateRefusal(m, ta[m.a.face], tb[m.b.face]);
      if (why) {
        // (A face named through its sub-assembly, from before parts inside were named by path: never guessed at, asked again.)
        const through = [[m.a, ta], [m.b, tb]].find(([r, t]) => !(t as FaceTable)[(r as MateRef).face] && !(r as MateRef).part.includes('/') && byId.get((r as MateRef).part)?.doc.instances?.length) as [MateRef, FaceTable] | undefined;
        problems.push({ mate: m.id, reason: through ? `${why} ${through[0].part} is a sub-assembly: a face of a part inside it is named by that part's path ("${through[0].part}/<part id>"); pick the face again.` : why });
        continue;
      }
      // (A cam mate holds nothing here: the follower's own mates place it; the joint tree couples it, robot/cam.ts.)
      if (m.kind === 'cam') continue;
      // A standalone cylindrical uses the existing concentric solve. Coupled non-lock mates are outside
      // this slice; do not silently infer a combined rank or switch the selected joint's semantics.
      if (m.kind === 'cylindrical' && mates.some(other => other !== m && host(other.b.part) === host(m.b.part) && other.kind !== 'lock' && other.kind !== 'cam' && !isLinkMateKind(other.kind))) {
        problems.push({ mate: m.id, reason: 'A cylindrical combined with other mates needs an unsupported coupled solve.' }); continue;
      }
      const fa0 = instA && isFlexibleChildPart(instA, m.a.part) ? unposeFlexibleFace(instA, m.a.part, ta[m.a.face]) : ta[m.a.face];
      const fb0 = instB && isFlexibleChildPart(instB, m.b.part) ? unposeFlexibleFace(instB, m.b.part, tb[m.b.face]) : tb[m.b.face];
      const sf0 = mateFacesOf(m, { a: fa0, b: fb0 });
      unposedFaces.set(m.id, sf0);
      const sf = {
        as: sf0.as,
        a: instA && isFlexibleChildPart(instA, m.a.part) ? reposeFlexibleFace(instA, m.a.part, sf0.a, instA.joints) : sf0.a,
        b: instB && isFlexibleChildPart(instB, m.b.part) ? reposeFlexibleFace(instB, m.b.part, sf0.b, instB.joints) : sf0.b,
      };
      faces.set(m.id, sf);
      if (isLinkMateKind(m.kind)) { linkCandidates.push(m); continue; }
      // Same-sense connector Z axes; only a connector's own flip may reverse its Z. This derived flip is
      // never stored on the cylindrical mate. The existing concentric analytic direction/position rows apply.
      valid.push(m.kind === 'cylindrical' ? { ...m, kind: 'concentric', flip: false } : sf.as === m.kind ? m : { ...m, kind: sf.as });
    }
    const label = (m: Mate) => { const k = mates.findIndex(x => x.id === m.id); return mateLabel(mates[k], k); };
    const fixedFace = (m: Mate) => faces.get(m.id)!.a, movingFace = (m: Mate) => faces.get(m.id)!.b;
    const fixedFaceCurrent = (m: Mate): MateFace => {
      const f = fixedFace(m);
      const ha = host(m.a.part), origA = byId.get(ha), currA = out.get(ha);
      if (!origA || !currA || !isFlexibleInstance(currA) || !isFlexibleChildPart(currA, m.a.part)) return f;
      const same = (() => {
        const a = origA.joints, b = currA.joints;
        if (a === b) return true;
        for (const k of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
          if (Math.abs((a?.[k] ?? 0) - (b?.[k] ?? 0)) > 1e-12) return false;
        }
        return true;
      })();
      if (same) return f;
      return reposeFlexibleFace(currA, m.a.part, unposedFaces.get(m.id)!.a, currA.joints);
    };
    const beforeById = before ? new Map(before.map(i => [i.id, i])) : undefined;
    const placementInBefore = (part: string): { R: Mat3; t: Vec3 } | undefined => {
      if (!beforeById) return undefined;
      if (part === BASE) return { R: IDENTITY, t: [0, 0, 0] };
      const bInst = beforeById.get(host(part));
      return bInst ? { R: rotationMatrix(bInst.rotation), t: [...bInst.position] as Vec3 } : undefined;
    };
    // Placements as solved so far (the base part at the origin).
    const placed = new Map<string, { R: Mat3; t: Vec3 }>([[BASE, { R: IDENTITY, t: [0, 0, 0] }]]);
    const moved = new Set(valid.map(m => host(m.b.part)));
    for (const inst of instances) if (!moved.has(inst.id)) placed.set(inst.id, { R: rotationMatrix(inst.rotation), t: [...inst.position] });
    const out = new Map(instances.map(i => [i.id, i])), freedom: Record<string, Freedom> = {};
    const hinges = new Map<string, Vec3>(), freeSlides = new Map<string, Vec3[]>();
    const screwDrivenRotByPart = new Map<string, DrivenRotRecord>();
    const retroRotatedParts = new Set<string>();
    const preRetroOut = new Map<string, PartInstance>();
  
    const canTurnScrewRefA = (m: Mate, fixedWorld: MateFace): boolean => {
      if (m.kind !== 'screw') return false;
      const ha = host(m.a.part);
      if (ha === BASE) return false;
      const instA = byId.get(ha);
      if (!instA || instA.grounded || isFlexibleChildPart(instA, m.a.part)) return false;
      const uW = unit((fixedWorld as Cylinder).axis);
      if (!moved.has(ha)) return true;
      const fA = freedom[ha];
      if (!fA || fA.turns === 0) return false;
      if (fA.turns >= 2) return true;
      const hA = hinges.get(ha);
      return !!hA && len(cross(hA, uW)) <= 1e-4;
    };
  
    let waiting = [...moved];
    while (waiting.length) {
      const ready = waiting.filter(id => valid.every(m => host(m.b.part) !== id || placed.has(host(m.a.part))));
      if (!ready.length) {
        // What is left moves in a loop (A placed by B placed by A): none of it can be solved.
        for (const id of waiting) for (const m of valid) if (host(m.b.part) === id) problems.push({ mate: m.id, reason: `${LOOP_REASON}: ${name(host(m.a.part))} is itself placed by mates to ${name(id)}. Fix one of the parts or delete a mate in the loop.` });
        for (const id of waiting) { const i = byId.get(id)!; placed.set(id, { R: rotationMatrix(i.rotation), t: [...i.position] }); }
        break;
      }
      for (const id of ready) {
        const own = valid.filter(m => host(m.b.part) === id), curInst = byId.get(id)!;
        const flexTree = isFlexibleInstance(curInst) ? subassemblyTreeOf(curInst.doc) : null;
        const baseOwn = flexTree ? own.filter(m => !isFlexibleChildPart(curInst, m.b.part)) : own;
        const childOwn = flexTree ? own.filter(m => isFlexibleChildPart(curInst, m.b.part)) : [];
        const singleChildOnly = !curInst.grounded && !baseOwn.length && childOwn.length > 0 && new Set(childOwn.map(m => linkOfPart(m.b.part))).size === 1;
        const useFlexibleSolve = !!flexTree && childOwn.length > 0 && !singleChildOnly;
  
        if (!useFlexibleSolve) {
          const lock = own.find(m => m.kind === 'lock');
          if (lock) {
            // Locked: its placement is the lock's, on the part it is locked to; the other mates are only checked.
            const ref = placed.get(host(lock.a.part))!, R = matMul(ref.R, rotationMatrix(lock.rel!.rotation)), t = add(apply(ref.R, lock.rel!.position), ref.t);
            const at = { ...curInst, rotation: eulerOf(R), position: t.map(v => clean(v)) as Vec3 };
            for (const m of own) {
              if (m === lock) continue;
              let why: string | null = null;
              if (m.kind === 'lock') {
                const R2 = matMul(placed.get(host(m.a.part))!.R, rotationMatrix(m.rel!.rotation)), t2 = add(apply(placed.get(host(m.a.part))!.R, m.rel!.position), placed.get(host(m.a.part))!.t);
                if (R2.some((v, k) => Math.abs(v - R[k]) > DIR_TOL) || len(sub(t2, t)) > POS_TOL) why = `it holds ${name(id)} somewhere else.`;
              } else {
                const refA = placed.get(host(m.a.part))!, fixedLocal = fixedFaceCurrent(m);
                const fW = placeFace(fixedLocal, refA.R, refA.t);
                const one = solveOne(at, [{ mate: m, fixed: fW, moving: movingFace(m), fixedLocal, refR: refA.R, refA, canTurnRefA: canTurnScrewRefA(m, fW), wasInst: beforeById?.get(id), refAWas: placementInBefore(m.a.part) }], label, name(id));
                const turn = degBetween((one.R[0] * R[0] + one.R[1] * R[1] + one.R[2] * R[2] + one.R[3] * R[3] + one.R[4] * R[4] + one.R[5] * R[5] + one.R[6] * R[6] + one.R[7] * R[7] + one.R[8] * R[8] - 1) / 2), off = len(sub(one.t, t));
                if (one.problems.length) why = one.problems[0].reason;
                else if (turn > 1e-6 || off > POS_TOL) why = `it holds ${name(id)} ${off > POS_TOL ? `${fmtNum(off)} mm` : ''}${off > POS_TOL && turn > 1e-6 ? ' and ' : ''}${turn > 1e-6 ? `${fmtNum(turn)}°` : ''} from where this mate puts it.`;
              }
              if (why) problems.push({ mate: m.id, reason: `Conflicts with ${label(lock)}: ${why}` });
            }
            placed.set(id, { R, t }); freedom[id] = { turns: 0, slides: 0 }; freeSlides.set(id, []); out.set(id, at);
            continue;
          }
          const inst = carried(curInst, host(own[0].a.part), placed.get(host(own[0].a.part))!, before);
          const r = solveOne(inst, own.map(m => {
            const ref = placed.get(host(m.a.part))!, fixedLocal = fixedFaceCurrent(m);
            const fW = placeFace(fixedLocal, ref.R, ref.t);
            return { mate: m, fixed: fW, moving: movingFace(m), fixedLocal, refR: ref.R, refA: ref, canTurnRefA: canTurnScrewRefA(m, fW), wasInst: beforeById?.get(id), refAWas: placementInBefore(m.a.part) };
          }), label, name(id));
          problems.push(...r.problems);
          placed.set(id, { R: r.R, t: r.t }); freedom[id] = r.freedom;
          if (r.hinge) hinges.set(id, r.hinge);
          freeSlides.set(id, r.freeSlides);
          if (own.length > r.problems.length) {
            out.set(id, { ...inst, rotation: eulerOf(r.R), position: r.t.map(v => clean(v)) as Vec3 });
            if (r.movingScrewRot) {
              screwDrivenRotByPart.set(id, {
                canonAxis: r.movingScrewRot.axis,
                unwrappedFromHomeRad: r.movingScrewRot.unwrappedFromHomeRad,
                incrementalFromBefore: r.movingScrewRot.incremental,
              });
            }
            for (const rt of r.refATurns) {
              const ha = host(rt.mate.a.part);
              if (ha === BASE) continue;
              if (!preRetroOut.has(ha)) preRetroOut.set(ha, out.get(ha)!);
              if (Math.abs(rt.refATurnRad) > 1e-9) {
                const pA = placed.get(ha)!;
                const D = axisAngle(rt.axis, rt.refATurnRad);
                const nextR = matMul(D, pA.R);
                const nextT = add(apply(D, sub(pA.t, rt.pivot)), rt.pivot);
                placed.set(ha, { R: nextR, t: nextT });
                out.set(ha, { ...out.get(ha)!, rotation: eulerOf(nextR), position: nextT.map(v => clean(v)) as Vec3 });
                retroRotatedParts.add(ha);
              }
              screwDrivenRotByPart.set(ha, {
                canonAxis: rt.axis,
                unwrappedFromHomeRad: rt.refAUnwrappedFromHomeRad,
                incrementalFromBefore: rt.incremental,
              });
            }
          }
          continue;
        }
  
        // Flexible sub-assembly occurrence with parent mates on articulated child link(s).
        let RRoot: Mat3 = rotationMatrix(curInst.rotation);
        let tRoot: Vec3 = [...curInst.position] as Vec3;
        let baseFreedom: Freedom = { turns: curInst.grounded ? 0 : 3, slides: curInst.grounded ? 0 : 3 };
        let baseSlides: Vec3[] = [];
        let baseHinge: Vec3 | null = null;
        let baseInst = curInst;
        let allowHostFreeDof = !curInst.grounded;
        let baseProblemsCount = 0;
        const toFlexTerm = (m: Mate): FlexibleTermInput => {
          const ref = placed.get(host(m.a.part))!, fixedLocal = fixedFaceCurrent(m);
          let mate = m;
          if (m.kind === 'path' && m.orientation === 'up-locked') {
            const currA = out.get(host(m.a.part));
            const localUp: Vec3 = m.upVector ?? [0, 0, 1];
            const posedUp = currA && currA.joints && isFlexibleInstance(currA) && isFlexibleChildPart(currA, m.a.part)
              ? (reposeFlexibleFace(currA, m.a.part, { kind: 'plane', point: [0, 0, 0], normal: localUp }, currA.joints) as Plane).normal
              : localUp;
            mate = { ...m, upVector: apply(ref.R, posedUp) };
          }
          return { mate, fixed: placeFace(fixedLocal, ref.R, ref.t), moving: unposedFaces.get(m.id)!.b, label: label(m) };
        };
        if (!curInst.grounded) {
          const anchorOwn = baseOwn.length ? baseOwn : childOwn.filter(m => linkOfPart(m.b.part) === linkOfPart(childOwn[0].b.part));
          const anchorLock = anchorOwn.find(m => m.kind === 'lock');
          if (anchorLock) {
            const ref = placed.get(host(anchorLock.a.part))!;
            RRoot = matMul(ref.R, rotationMatrix(anchorLock.rel!.rotation));
            tRoot = add(apply(ref.R, anchorLock.rel!.position), ref.t);
            baseFreedom = { turns: 0, slides: 0 };
            allowHostFreeDof = false;
          } else {
            baseInst = carried(curInst, host(anchorOwn[0].a.part), placed.get(host(anchorOwn[0].a.part))!, before);
            const rb = solveOne(baseInst, anchorOwn.map(m => {
              const ref = placed.get(host(m.a.part))!, fixedLocal = fixedFaceCurrent(m);
              const fW = placeFace(fixedLocal, ref.R, ref.t);
              return { mate: m, fixed: fW, moving: movingFace(m), fixedLocal, refR: ref.R, refA: ref, canTurnRefA: canTurnScrewRefA(m, fW), wasInst: beforeById?.get(id), refAWas: placementInBefore(m.a.part) };
            }), label, name(id));
            problems.push(...rb.problems);
            baseProblemsCount = rb.problems.length;
            RRoot = rb.R; tRoot = rb.t; baseFreedom = rb.freedom; baseSlides = rb.freeSlides; baseHinge = rb.hinge;
            allowHostFreeDof = !anchorOwn.some(m => m.kind === 'lock') && (baseOwn.length === 0 || baseFreedom.turns > 0 || baseFreedom.slides > 0);
          }
        }
        const solveTargets = childOwn;
        const baseConstraintTerms = baseOwn.filter(m => m.kind !== 'lock').map(toFlexTerm);
        const flexRes = solveFlexibleOccurrenceMates({
          inst: baseInst,
          R: RRoot,
          t: tRoot,
          baseTerms: baseConstraintTerms,
          childTerms: solveTargets.map(toFlexTerm),
          allowHostFreeDof,
          partName: name(id),
        });
        problems.push(...flexRes.problems);
        placed.set(id, { R: flexRes.R, t: flexRes.t });
        freedom[id] = baseFreedom;
        if (baseHinge) hinges.set(id, baseHinge);
        freeSlides.set(id, baseSlides);
        if ((!curInst.grounded && baseOwn.length > baseProblemsCount) || flexRes.problems.length < solveTargets.length) {
          const nextOut: PartInstance = { ...baseInst, rotation: eulerOf(flexRes.R), position: flexRes.t.map(v => clean(v)) as Vec3 };
          if (flexRes.joints !== undefined) nextOut.joints = flexRes.joints;
          else delete nextOut.joints;
          out.set(id, nextOut);
        }
      }
      waiting = waiting.filter(id => !ready.includes(id));
    }
  
    if (linkCandidates.length > 0 || retroRotatedParts.size > 0) {
      const baselineInsts = instances.map(i => preRetroOut.get(i.id) ?? out.get(i.id)!);
      const baselineById = new Map(baselineInsts.map(i => [i.id, i]));
      const linkRes = linkCandidates.length > 0
        ? solveLinkCouplings({
            linkMates: linkCandidates,
            allMates: mates,
            placed,
            moved,
            freedom,
            hinges,
            freeSlides,
            facesOfFn: m => faces.get(m.id)!,
            before,
            externalDrivenRotByPart: screwDrivenRotByPart,
            nameFn: name,
            labelFn: label,
          })
        : { problems: [], updatedParts: new Set<string>(), drivenRotByPart: new Map<string, DrivenRotRecord>(), allCompPartIds: new Set<string>() };
      problems.push(...linkRes.problems);
      for (const pid of linkRes.updatedParts) {
        const p = placed.get(pid)!;
        const cur = out.get(pid)!;
        out.set(pid, { ...cur, rotation: eulerOf(p.R), position: p.t.map(v => clean(v)) as Vec3 });
      }
  
      const combinedDrivenRots = new Map<string, DrivenRotRecord>(screwDrivenRotByPart);
      for (const [pid, rec] of linkRes.drivenRotByPart) combinedDrivenRots.set(pid, rec);
  
      const dirty = new Set<string>([...retroRotatedParts, ...linkRes.updatedParts]);
      if (linkRes.drivenRotByPart.size) {
        for (const m of valid) {
          if (m.kind !== 'screw') continue;
          const ha = host(m.a.part), hb = host(m.b.part);
          if (linkRes.drivenRotByPart.has(ha) || linkRes.drivenRotByPart.has(hb)) dirty.add(hb);
        }
      }
  
      if (dirty.size) {
        const linkScrewDelta = new Map<string, { deltaRad: number; incremental: boolean }>();
        if (linkRes.drivenRotByPart.size) {
          for (const m of valid) {
            if (m.kind !== 'screw') continue;
            const ha = host(m.a.part), hb = host(m.b.part);
            if (!linkRes.drivenRotByPart.has(ha) && !linkRes.drivenRotByPart.has(hb)) continue;
            const recA = combinedDrivenRots.get(ha), recB = combinedDrivenRots.get(hb);
            if (!recA && !recB) continue;
            const pA = placed.get(ha)!;
            const uWorld = unit(apply(pA.R, localFaceFrame(fixedFace(m)).axis));
            const deltaRad = (recB ? dot(recB.canonAxis, uWorld) * recB.unwrappedFromHomeRad : 0) - (recA ? dot(recA.canonAxis, uWorld) * recA.unwrappedFromHomeRad : 0);
            const incremental = Boolean(recA?.incrementalFromBefore || recB?.incrementalFromBefore);
            linkScrewDelta.set(m.id, { deltaRad, incremental });
          }
        }
  
        const solvedInPass2 = new Set<string>();
        let rem = [...moved];
        while (rem.length) {
          const ready2 = rem.filter(id => valid.every(m => host(m.b.part) !== id || !moved.has(host(m.a.part)) || solvedInPass2.has(host(m.a.part))));
          if (!ready2.length) break;
          for (const id of ready2) {
            solvedInPass2.add(id);
            const own = valid.filter(m => host(m.b.part) === id);
            const hasScrew = own.some(m => m.kind === 'screw');
            const directLinkScrew = dirty.has(id) && hasScrew;
            const parentMoved = own.some(m => dirty.has(host(m.a.part)));
            if (!directLinkScrew && !parentMoved) continue;
  
            const lock = own.find(m => m.kind === 'lock');
            if (lock) {
              const ref = placed.get(host(lock.a.part))!;
              const R = matMul(ref.R, rotationMatrix(lock.rel!.rotation));
              const t = add(apply(ref.R, lock.rel!.position), ref.t);
              placed.set(id, { R, t });
              out.set(id, { ...out.get(id)!, rotation: eulerOf(R), position: t.map(v => clean(v)) as Vec3 });
              dirty.add(id);
              continue;
            }
  
            const refInstsForScrew = before ?? baselineInsts;
            const refInstById = new Map(refInstsForScrew.map(i => [i.id, i]));
            const refPlacement = (part: string): { R: Mat3; t: Vec3 } | undefined => {
              if (part === BASE) return { R: IDENTITY, t: [0, 0, 0] };
              const ri = refInstById.get(host(part));
              return ri ? { R: rotationMatrix(ri.rotation), t: [...ri.position] as Vec3 } : undefined;
            };
  
            const seedInst = (directLinkScrew || hasScrew)
              ? out.get(id)!
              : carried(baselineById.get(id)!, host(own[0].a.part), placed.get(host(own[0].a.part))!, baselineInsts);
            const r = solveOne(seedInst, own.map(m => {
              const ref = placed.get(host(m.a.part))!;
              const fW = placeFace(fixedFace(m), ref.R, ref.t);
              const lsd = linkScrewDelta.get(m.id);
              return {
                mate: m,
                fixed: fW,
                moving: movingFace(m),
                fixedLocal: fixedFace(m),
                refR: ref.R,
                refA: ref,
                canTurnRefA: canTurnScrewRefA(m, fW),
                wasInst: refInstById.get(id),
                refAWas: refPlacement(m.a.part),
                unwrappedLinkDeltaRad: lsd?.deltaRad,
                unwrappedLinkIsIncremental: lsd?.incremental,
              };
            }), label, name(id));
            if (!r.problems.length) {
              placed.set(id, { R: r.R, t: r.t });
              freedom[id] = r.freedom;
              if (r.hinge) hinges.set(id, r.hinge);
              else hinges.delete(id);
              freeSlides.set(id, r.freeSlides);
              out.set(id, { ...seedInst, rotation: eulerOf(r.R), position: r.t.map(v => clean(v)) as Vec3 });
              dirty.add(id);
            } else {
              for (const p of r.problems) {
                if (!problems.some(prev => prev.mate === p.mate && prev.reason === p.reason)) problems.push(p);
              }
            }
          }
          rem = rem.filter(id => !ready2.includes(id));
        }
      }
    }
    reconcileClosedLoopSubgraphs({
      basePartId: BASE,
      loopReason: LOOP_REASON,
      planesAligned,
      instances,
      allMates: mates,
      valid,
      faces,
      placed,
      out,
      problems,
      freedom,
      hinges,
      freeSlides,
      moved,
      before,
    });
    const freedomAxes: Record<string, FreedomAxes> = {};
    for (const [id, f] of Object.entries(freedom)) {
      freedomAxes[id] = {
        slideAxes: freeSlides.get(id) ?? [],
        turnAxis: f.turns === 1 ? (hinges.get(id) ?? null) : null,
      };
    }
    return { instances: instances.map(i => out.get(i.id)!), problems, pending: false, freedom, freedomAxes };
  }
  
  /** Capture immutable initial `{ a, b }` home offsets for Gear, Rack-and-Pinion, or Screw mates. */
  function captureLinkHome(
    instances: readonly PartInstance[],
    matesBefore: readonly Mate[],
    mate: Mate,
    tables: (part: string) => FaceTable | undefined,
  ): { a: number; b: number } | undefined {
    return captureLinkHomeImpl(instances, matesBefore, mate, tables, mateFacesOf, solveAssembly);
  }
  
  /** Handle viewport gizmo drag on any instance connected to Gear, Rack-and-Pinion, or Screw mates. */
  function solveMechanicalLinkDrag(params: {
    instances: readonly PartInstance[];
    mates: readonly Mate[];
    draggedId: string;
    candidatePose: { position: Vec3; rotation: Vec3 };
    tables: (part: string) => FaceTable | undefined;
    before?: readonly PartInstance[];
  }): { instances: PartInstance[]; mates: Mate[]; problems: Problem[] } | null {
    return solveMechanicalLinkDragImpl({ ...params, facesOfFn: mateFacesOf, solveFn: solveAssembly });
  }
  
  /** What a lock keeps: b's placement in a's own coordinates (a: the base part at the origin, or an instance). */
  return { solveAssembly, captureLinkHome, solveMechanicalLinkDrag };
}

export function lockRel(a: { position: readonly number[]; rotation: readonly number[] } | null, b: { position: readonly number[]; rotation: readonly number[] }): { position: Vec3; rotation: Vec3 } {
  const Ra = a ? rotationMatrix(a.rotation) : IDENTITY, ta: Vec3 = a ? [...a.position] as Vec3 : [0, 0, 0], RaT = transpose(Ra);
  return { rotation: eulerOf(matMul(RaT, rotationMatrix(b.rotation))), position: apply(RaT, sub([...b.position] as Vec3, ta)).map(v => clean(v)) as Vec3 };
}

/** An instance moved rigidly with its reference part, when that part moved since `before` and it did not. */
function carried(inst: PartInstance, ref: string, now: { R: Mat3; t: Vec3 }, before: readonly PartInstance[] | undefined): PartInstance {
  const was = before?.find(i => i.id === inst.id), refWas = before?.find(i => i.id === ref);
  const same = (a: readonly number[], b: readonly number[]) => a.every((v, k) => v === b[k]);
  if (!was || !refWas || !same(was.position, inst.position) || !same(was.rotation, inst.rotation)) return inst;
  const Ro = rotationMatrix(refWas.rotation);
  if (same(Ro, now.R) && same(refWas.position, now.t)) return inst;
  const D = matMul(now.R, transpose(Ro));
  return { ...inst, rotation: eulerOf(matMul(D, rotationMatrix(inst.rotation))), position: add(apply(D, sub(inst.position as Vec3, refWas.position as Vec3)), now.t) };
}

interface Term {
  mate: Mate;
  fixed: MateFace;
  moving: MateFace;
  fixedLocal?: MateFace;
  refR?: Mat3;
  refA?: { R: Mat3; t: Vec3 };
  canTurnRefA?: boolean;
  wasInst?: PartInstance;
  refAWas?: { R: Mat3; t: Vec3 };
  unwrappedLinkDeltaRad?: number;
  unwrappedLinkIsIncremental?: boolean;
  pathSample?: PathSample;
  slotAxis?: Vec3;
  slotSegments?: CurveSegment[];
  slotSample?: PathSample;
  screwAxialMm?: number;
}

interface ScrewRefATurn {
  mate: Mate;
  refATurnRad: number;
  refAUnwrappedFromHomeRad: number;
  incremental: boolean;
  pivot: Vec3;
  axis: Vec3;
}

interface SolveOneResult {
  R: Mat3;
  t: Vec3;
  problems: Problem[];
  freedom: Freedom;
  hinge: Vec3 | null;
  freeSlides: Vec3[];
  refATurns: ScrewRefATurn[];
  movingScrewRot?: { axis: Vec3; unwrappedFromHomeRad: number; incremental: boolean };
}

const clamp01 = (v: number) => v <= 0 ? 0 : v >= 1 ? 1 : v;
const clampRange = (v: number, lo: number, hi: number) => v <= lo ? lo : v >= hi ? hi : v;

/** One instance placed by its mates (each to faces already placed), from where it stands. */
function solveOne(inst: PartInstance, terms: Term[], label: (m: Mate) => string, partName: string): SolveOneResult {
  const problems: Problem[] = [];
  // 1. Rotation: each mate asks R·u = v for a direction u of the moving face (a normal, an axis).
  const dirs: { u: Vec3; v: Vec3; mate: Mate }[] = [], accepted: Term[] = [];
  let frame: Mat3 | null = null;
  const Rcur = rotationMatrix(inst.rotation);
  const t0Init: Vec3 = [...inst.position] as Vec3;
  // Precompute deterministic path frames and slot axes in world coordinates.
  for (const term of terms) {
    if (term.mate.kind === 'path') {
      const segs = mateCurveSegments(term.fixed)!;
      const totalLen = segmentsLength(segs);
      const s = term.mate.pathDistance !== undefined
        ? clampRange(term.mate.pathDistance, 0, totalLen)
        : term.mate.pathRatio !== undefined
          ? clamp01(term.mate.pathRatio) * totalLen
          : projectPointOntoSegments(segs, add(apply(Rcur, term.moving.point), t0Init)).s;
      const orient = term.mate.orientation ?? 'free';
      const localUp: Vec3 = term.mate.upVector ?? [0, 0, 1];
      const worldUp = term.refR ? apply(term.refR, localUp) : localUp;
      term.pathSample = evaluatePathAtArcLength(segs, s, orient, worldUp, !!term.mate.flip);
    } else if (term.mate.kind === 'slot') {
      term.slotSegments = mateCurveSegments(term.fixed)!;
      if (term.fixed.kind === 'slot' || term.fixed.kind === 'circle') {
        term.slotAxis = unit(term.fixed.axis);
      } else if (term.fixed.kind === 'line') {
        const lineDir = unit(term.fixed.axis);
        const curAxis = apply(Rcur, (term.moving as Cylinder).axis);
        const perp = sub(curAxis, mul(lineDir, dot(curAxis, lineDir)));
        term.slotAxis = len(perp) > 1e-6 ? unit(perp) : perpendiculars(lineDir)[0];
      }
    }
  }
  // One explicit universal reuses the existing perpendicular-direction solve and three point rows.
  // Combining it with other mates needs a coupled solve/rank analysis outside this slice; locks are
  // checked separately at their captured pose by solveAssembly. Refuse instead of reporting false DoF.
  const universals = terms.filter(t => t.mate.kind === 'universal');
  if (universals.length && terms.length > 1) {
    const rest = solveOne(inst, terms.filter(t => t.mate.kind !== 'universal'), label, partName);
    return { ...rest, problems: [...rest.problems, ...universals.map(t => ({ mate: t.mate.id, reason: 'A universal combined with other mates needs an unsupported coupled solve.' }))] };
  }
  // One ball anchor (including redundant mates on that same point) is a point-only joint. Distinct
  // anchors need a coupled rotational solve, which this analytic slice does not implement.
  const balls = terms.filter(t => t.mate.kind === 'ball');
  const unsupported = balls.filter(t => len(sub(t.moving.point, balls[0].moving.point)) > POS_TOL);
  if (unsupported.length) {
    const rest = solveOne(inst, terms.filter(t => !unsupported.includes(t)), label, partName);
    return { ...rest, problems: [...rest.problems, ...unsupported.map(t => ({ mate: t.mate.id, reason: 'Ball mates at different points of one moving part need an unsupported rotational solve.' }))] };
  }
  // Mates with a set sense first; an axis either way round then takes the sense that fits them (or, when
  // both fit, the one nearer how the part stands).
  const free = (t: Term) => (t.mate.kind === 'concentric' || t.mate.kind === 'slot' || t.mate.kind === 'screw') && t.mate.flip === undefined || roundPair(t);
  // Angles, universals and flat-to-round tangents hold a direction at an angle to another, not onto it: they come after.
  const cone = (t: Term) => t.mate.kind === 'angle' || t.mate.kind === 'universal' || t.mate.kind === 'tangent' && !roundPair(t);
  // A path mate in `free` orientation constrains position only (no rotational direction).
  const positionOnlyPath = (t: Term) => t.mate.kind === 'path' && (t.mate.orientation ?? 'free') === 'free';
  // (A sphere's mates and free-orientation path mates hold position only: no direction.)
  const turning = terms.filter(t => t.fixed.kind !== 'sphere' && t.moving.kind !== 'sphere' && !positionOnlyPath(t));
  const angles = turning.filter(cone);
  const directionsOfTerm = (term: Term) => term.mate.kind === 'fastened'
    ? [{ u: (term.moving as Plane).normal, v: mul((term.fixed as Plane).normal, term.mate.flip ? -1 : 1) }, { u: (term.moving as Plane).x!, v: (term.fixed as Plane).x! }]
    : term.mate.kind === 'path'
      ? [{ u: (term.moving as Plane).x!, v: term.pathSample!.tangent }, { u: (term.moving as Plane).normal, v: term.pathSample!.normal }]
      : [directionOf(term)];
  const misfitAgainst = (
    curDirs: readonly { u: Vec3; v: Vec3; mate: Mate }[],
    curFrame: Mat3 | null,
    term: Term,
    u: Vec3,
    v: Vec3,
  ): string | null => {
    if (curFrame) {
      const off = len(sub(apply(curFrame, u), v));
      return off > DIR_TOL ? `${curDirs.map(d => label(d.mate)).filter((x, i, all) => all.indexOf(x) === i).join(' and ')}: they turn ${partName} so this face points ${fmtNum(degBetween(dot(apply(curFrame, u), v)))}° away from where it must.` : null;
    }
    const d = curDirs.find(d => Math.abs(dot(u, d.u) - dot(v, d.v)) > DIR_TOL);
    if (!d) return null;
    // The same face (or a parallel one) already pointed by that mate: say how far this one would turn it.
    const c = dot(u, d.u);
    if (Math.abs(c) > 1 - DIR_TOL) {
      const turn = fmtNum(degBetween(dot(v, d.v) * Math.sign(c)));
      return d.mate.b.face === term.mate.b.face ? `${label(d.mate)}: it already sets which way this face of ${partName} points, and this mate would turn it ${turn}° from there.`
        : `${label(d.mate)}: it already sets which way a face of ${partName} parallel to this one points, and this mate would turn them ${turn}° from there.`;
    }
    return `${label(d.mate)}: on ${partName} its face is ${fmtNum(degBetween(c))}° from that mate's face, but the faces they mate to are ${fmtNum(degBetween(dot(v, d.v)))}° apart.`;
  };
  const trySolveDirectionSubset = (
    subset: readonly Term[],
  ): { ok: true; dirs: { u: Vec3; v: Vec3; mate: Mate }[]; frame: Mat3 | null } | { ok: false } => {
    const subDirs: { u: Vec3; v: Vec3; mate: Mate }[] = [];
    let subFrame: Mat3 | null = null;
    for (const candidate of [...subset.filter(t => !free(t)), ...subset.filter(free)]) {
      for (const { u, v: v0 } of directionsOfTerm(candidate)) {
        let v = v0;
        let conflict = misfitAgainst(subDirs, subFrame, candidate, u, v0);
        if (free(candidate)) {
          const back = mul(v0, -1);
          const fitsBack = !misfitAgainst(subDirs, subFrame, candidate, u, back);
          const nearer = dot(apply(subFrame ?? Rcur, u), v0) >= 0 ? v0 : back;
          v = conflict ? back : fitsBack ? nearer : v0;
          if (!conflict || fitsBack) conflict = null;
        }
        if (conflict) return { ok: false };
        subDirs.push({ u, v, mate: candidate.mate });
        // Two independent directions fix the rotation: the frame they span on the part onto their partners' frame.
        if (!subFrame && len(cross(u, subDirs[0].u)) > 1e-6) {
          subFrame = matMul(orthoFrame(subDirs[0].v, v), transpose(orthoFrame(subDirs[0].u, u)));
        }
      }
    }
    return { ok: true, dirs: subDirs, frame: subFrame };
  };
  for (const term of turning.filter(t => !cone(t))) {
    const solvedSubset = trySolveDirectionSubset([...accepted, term]);
    if (solvedSubset.ok) {
      dirs.length = 0;
      dirs.push(...solvedSubset.dirs);
      frame = solvedSubset.frame;
      accepted.push(term);
      continue;
    }
    // Chronological conflict attribution: `accepted` was consistent, so `term` is the conflicting mate
    // and its diagnostic must cite the already-accepted mate(s), never `term` itself.
    const tempDirs = dirs.slice();
    let tempFrame = frame;
    let conflict: string | null = null;
    for (const { u, v: v0 } of directionsOfTerm(term)) {
      let v = v0;
      let c = misfitAgainst(tempDirs, tempFrame, term, u, v0);
      if (free(term)) {
        const back = mul(v0, -1);
        const fitsBack = !misfitAgainst(tempDirs, tempFrame, term, u, back);
        const nearer = dot(apply(tempFrame ?? Rcur, u), v0) >= 0 ? v0 : back;
        v = c ? back : fitsBack ? nearer : v0;
        if (!c || fitsBack) c = null;
      }
      if (c) {
        conflict = c;
        break;
      }
      tempDirs.push({ u, v, mate: term.mate });
      if (!tempFrame && len(cross(u, tempDirs[0].u)) > 1e-6) {
        tempFrame = matMul(orthoFrame(tempDirs[0].v, v), transpose(orthoFrame(tempDirs[0].u, u)));
      }
    }
    if (conflict) problems.push({ mate: term.mate.id, reason: `Conflicts with ${conflict}` });
  }
  // One direction (or parallel ones): the smallest turn from where the part stands.
  let R = frame ?? (dirs.length ? matMul(turnOnto(unit(apply(Rcur, dirs[0].u)), unit(dirs[0].v)), Rcur) : Rcur);
  // Angles: each turns the part about the one axis left free (the fixed direction, else the first angle's
  // partner normal) by the smallest turn that sets it; with the rotation already fixed it is only checked.
  let hinge: Vec3 | null = frame ? null : dirs.length ? unit(dirs[0].v) : null;
  // Free turns: none once the rotation is fixed, one about the hinge, two when an angle alone holds it.
  let turns = frame ? 0 : dirs.length ? 1 : 3;
  // Coupled parallel concentric axes: two non-coaxial parallel axes fix the turn around their shared axis
  // (e.g. a two-hole bracket on two pins), or report the exact axis-spacing contradiction.
  const axialRefused: Term[] = [];
  let axialFixedBy: Mate[] | null = null;
  if (!frame && hinge) {
    const acceptedSet = new Set(accepted);
    const axials = terms.filter(t => acceptedSet.has(t) && t.mate.kind === 'concentric' && t.fixed.kind === 'cylinder' && t.moving.kind === 'cylinder');
    if (axials.length >= 2) {
      const hingeAxis = hinge;
      const anchor = axials[0];
      const projPerp = (v: Vec3): Vec3 => sub(v, mul(hingeAxis, dot(v, hingeAxis)));
      for (const other of axials.slice(1)) {
        const dA = projPerp(sub(other.fixed.point, anchor.fixed.point));
        const dB = projPerp(apply(R, sub(other.moving.point, anchor.moving.point)));
        const lenA = len(dA), lenB = len(dB);
        if (Math.abs(lenA - lenB) > POS_TOL) {
          problems.push({ mate: other.mate.id, reason: `Conflicts with ${label(anchor.mate)}: the two axes on ${partName} are ${fmtNum(lenB)} mm apart, but their partner axes are ${fmtNum(lenA)} mm apart.` });
          axialRefused.push(other);
          const idx = accepted.indexOf(other);
          if (idx >= 0) accepted.splice(idx, 1);
          const dirIdx = dirs.findIndex(d => d.mate === other.mate);
          if (dirIdx >= 0) dirs.splice(dirIdx, 1);
          continue;
        }
        if (lenA > POS_TOL) {
          if (!frame) {
            const uB = unit(dB), uA = unit(dA);
            const phi = Math.atan2(dot(hingeAxis, cross(uB, uA)), dot(uB, uA));
            R = matMul(axisAngle(hingeAxis, phi), R);
            frame = R; hinge = null; turns = 0;
            axialFixedBy = [anchor.mate, other.mate];
          } else {
            const off = len(sub(dB, dA));
            if (off > POS_TOL) {
              const by = (axialFixedBy ?? [anchor.mate]).map(label).join(' and ');
              problems.push({ mate: other.mate.id, reason: `Conflicts with ${by}: they hold ${partName} ${fmtNum(off)} mm from where this mate puts it.` });
              axialRefused.push(other);
              const idx = accepted.indexOf(other);
              if (idx >= 0) accepted.splice(idx, 1);
              const dirIdx = dirs.findIndex(d => d.mate === other.mate);
              if (dirIdx >= 0) dirs.splice(dirIdx, 1);
            }
          }
        }
      }
    }
  }
  for (const term of angles) {
    // An angle: the moving normal at `angle` to the partner's (opposed); a tangent: the axis square to the face's normal.
    const dirOf = (f: MateFace) => f.kind === 'plane' ? f.normal : (f as Cylinder).axis;
    const u = dirOf(term.moving), n = dirOf(term.fixed);
    const w = term.mate.kind === 'angle' && !planesAligned(term.mate) ? mul(n, -1) : n, c = term.mate.kind === 'angle' ? Math.cos((term.mate.angle ?? 0) * DEG) : 0, a = apply(R, u);
    const fixedBy = (axialFixedBy ?? dirs.map(d => d.mate)).map(label).filter((x, i, all) => all.indexOf(x) === i).join(' and ') || 'the angle before it';
    if (frame) {
      if (Math.abs(dot(a, w) - c) > DIR_TOL) problems.push({ mate: term.mate.id, reason: `Conflicts with ${fixedBy}: they hold this face of ${partName} at ${fmtNum(degBetween(dot(a, w)))}° to its partner.` });
      else accepted.push(term);
      continue;
    }
    if (!hinge) {
      // Nothing holds the part yet: the smallest turn of this face onto the cone around its partner.
      const k = cross(a, w), s = len(k);
      const axis = s > 1e-12 ? mul(k, 1 / s) : perpendiculars(a)[0];
      R = matMul(axisAngle(axis, Math.acos(Math.max(-1, Math.min(1, dot(a, w)))) - Math.acos(Math.max(-1, Math.min(1, c)))), R);
      hinge = w; turns = Math.abs(c) > 1 - 1e-12 ? 1 : 2; accepted.push(term); continue;
    }
    // A cos φ + B sin φ = C for the turn φ about the hinge.
    const along = mul(hinge, dot(a, hinge)), across = sub(a, along);
    const A = dot(across, w), B = dot(cross(hinge, across), w), C = c - dot(along, w), r = Math.hypot(A, B);
    const lo = degBetween(dot(along, w) + r), hi = degBetween(dot(along, w) - r);
    if (r < 1e-12 ? Math.abs(C) > DIR_TOL : Math.abs(C) > r + DIR_TOL) {
      problems.push({ mate: term.mate.id, reason: `Conflicts with ${fixedBy}: turning ${partName} about the axis they leave free, this face can only be ${fmtNum(lo)}° to ${fmtNum(hi)}° from its partner.` });
      continue;
    }
    if (r >= 1e-12) {
      const phi0 = Math.atan2(B, A), d = Math.acos(Math.max(-1, Math.min(1, C / r)));
      const wrap = (x: number) => Math.atan2(Math.sin(x), Math.cos(x)), p1 = wrap(phi0 + d), p2 = wrap(phi0 - d);
      R = matMul(axisAngle(hinge, Math.abs(p1) <= Math.abs(p2) ? p1 : p2), R);
    }
    frame = R; turns = 0; accepted.push(term);
  }
  // 2. Position: each mate asks g·t = h along one direction (flat faces) or two (an axis); the move is the
  // smallest from where the part stands. A mate whose demand the earlier ones already fix differently is refused.
  // Restore authored order so earlier mates hold priority over later conflicting ones regardless of axis-sense sorting.
  accepted.push(...terms.filter(t => t.fixed.kind === 'sphere' || t.moving.kind === 'sphere' || positionOnlyPath(t)));
  const acceptedForPos = new Set(accepted);
  const ordered = terms.filter(t => acceptedForPos.has(t));
  const t0: Vec3 = [...inst.position] as Vec3;
  // Resolve Screw helical twist & axial target after R's axis is established.
  const screwRefused: Term[] = [];
  const refATurns: ScrewRefATurn[] = [];
  let movingScrewRot: SolveOneResult['movingScrewRot'];
  let screwFrameLocked = !!frame;
  for (const term of ordered) {
    if (term.mate.kind === 'screw') {
      const fWorld = term.fixed as Cylinder;
      const mLocal = term.moving as Cylinder;
      const fLocal = localFaceFrame(term.fixedLocal ?? fWorld);
      const isDriven = term.mate.driveAngle !== undefined || term.mate.driveDistance !== undefined;
      const sRes = resolveScrewTerm({
        mate: term.mate,
        fixedWorld: { point: fWorld.point, axis: fWorld.axis },
        movingLocal: { point: mLocal.point, axis: mLocal.axis },
        fixedLocal: fLocal,
        R,
        instPosition: t0,
        frameLocked: screwFrameLocked,
        canTurnRefA: term.canTurnRefA,
        refA: term.refA ?? { R: IDENTITY, t: [0, 0, 0] },
        wasInst: term.wasInst,
        refAWas: term.refAWas,
        unwrappedLinkDeltaRad: term.unwrappedLinkDeltaRad,
        unwrappedLinkIsIncremental: term.unwrappedLinkIsIncremental,
        labelFn: label,
        partName,
      });
      if (sRes.problem) {
        problems.push(sRes.problem);
        screwRefused.push(term);
        continue;
      }
      R = sRes.R;
      term.screwAxialMm = sRes.targetAxialMm;
      if (sRes.refAUnwrappedFromHomeRad !== undefined) {
        refATurns.push({
          mate: term.mate,
          refATurnRad: sRes.refATurnRad ?? 0,
          refAUnwrappedFromHomeRad: sRes.refAUnwrappedFromHomeRad,
          incremental: !isDriven,
          pivot: fWorld.point,
          axis: unit(fWorld.axis),
        });
      }
      if (sRes.movingUnwrappedFromHomeRad !== undefined) {
        movingScrewRot = {
          axis: unit(fWorld.axis),
          unwrappedFromHomeRad: sRes.movingUnwrappedFromHomeRad,
          incremental: !isDriven,
        };
      }
      if (isDriven) screwFrameLocked = true;
    }
  }
  const activeOrdered = ordered.filter(x => !screwRefused.includes(x));
  // Resolve exact clamped slot centerline sample using solved rotation R.
  for (const term of activeOrdered) {
    if (term.mate.kind === 'slot') {
      const segs = term.slotSegments!;
      const totalLen = segmentsLength(segs);
      const s = term.mate.pathDistance !== undefined
        ? clampRange(term.mate.pathDistance, 0, totalLen)
        : term.mate.pathRatio !== undefined
          ? clamp01(term.mate.pathRatio) * totalLen
          : projectPointOntoSegments(segs, add(apply(R, term.moving.point), t0)).s;
      term.slotSample = evaluatePathAtArcLength(segs, s, 'up-locked', term.slotAxis!);
    }
  }
  const basis: { q: Vec3; s: number }[] = [], refused: Term[] = [];
  for (const term of activeOrdered) {
    const added: { q: Vec3; s: number }[] = [];
    let off = 0;
    for (const { g, h } of rowsOf(term, R)) {
      let gp = g, r = h - dot(g, t0);
      for (const b of [...basis, ...added]) { const c = dot(gp, b.q); gp = sub(gp, mul(b.q, c)); r -= c * b.s; }
      const n = len(gp);
      if (n > 1e-9) added.push({ q: mul(gp, 1 / n), s: r / n });
      else if (Math.abs(r) > POS_TOL) { off = Math.abs(r); break; }
    }
    if (!off) { basis.push(...added); continue; }
    refused.push(term);
    const before = activeOrdered.slice(0, activeOrdered.indexOf(term)).filter(x => !refused.includes(x) && rowsOf(x, R).length > 0).map(x => label(x.mate));
    problems.push({ mate: term.mate.id, reason: `Conflicts with ${before.length ? before.join(' and ') : 'the mates before it'}: they hold ${partName} ${fmtNum(off)} mm from where this mate puts it.` });
  }
  // Round-to-round tangents: the axes a fixed distance apart, met by the smallest move the linear mates allow.
  let t = basis.reduce((acc, b) => add(acc, mul(b.q, b.s)), t0);
  const held = basis.map(b => b.q);
  const rounds = activeOrdered.filter(roundPair);
  let roundHolds = 0; // directions the round tangents take (each one, a wedge two)
  // Two of them on parallel axes, with nothing else holding the part across them: wedged against both.
  if (rounds.length >= 2) {
    const r = placeWedge(rounds[0], rounds[1], R, t, held);
    if (r && 't' in r) { t = r.t; rounds.splice(0, 2); roundHolds += 2; }
    else if (r) {
      const [one, other] = rounds;
      refused.push(other); rounds.splice(1, 1);
      problems.push({ mate: other.mate.id, reason: `Conflicts with ${label(one.mate)}: ${r.why}` });
    }
  }
  for (const term of rounds) {
    const r = placeRound(term, R, t, held);
    if ('t' in r) { t = r.t; roundHolds += r.holds; continue; }
    refused.push(term);
    // What holds it: every mate placed by position before it (the linear ones, and earlier round ones).
    const before = activeOrdered.filter(x => x !== term && !refused.includes(x) && (!roundPair(x) || activeOrdered.indexOf(x) < activeOrdered.indexOf(term)) && (roundPair(x) || rowsOf(x, R).length > 0)).map(x => label(x.mate));
    problems.push({ mate: term.mate.id, reason: `Conflicts with ${before.length ? before.join(' and ') : 'the mates before it'}: they hold ${partName} so the axes can only be ${r.range} apart, not ${fmtNum(r.want)} mm.` });
  }
  // A mate refused for its position (or parallel axis spacing or screw angle) gives up its direction too: solve again without it.
  if (refused.length || axialRefused.length || screwRefused.length) {
    const again = solveOne(inst, activeOrdered.filter(x => !refused.includes(x)), label, partName);
    return {
      R: again.R,
      t: again.t,
      problems: [...problems, ...again.problems],
      freedom: again.freedom,
      hinge: again.hinge,
      freeSlides: again.freeSlides,
      refATurns: again.refATurns,
      movingScrewRot: again.movingScrewRot,
    };
  }
  let slides = Math.max(0, 3 - basis.length - roundHolds);
  let freeTravelTangent: Vec3 | undefined;
  // Path and Slot mates leave 1 sliding DoF along their curve/slot centerline unless other mates fix that tangent.
  const travelTerm = activeOrdered.find(x => (x.mate.kind === 'path' || x.mate.kind === 'slot') && !refused.includes(x));
  if (travelTerm) {
    const tangent = travelTerm.mate.kind === 'path' ? travelTerm.pathSample!.tangent : travelTerm.slotSample!.tangent;
    const otherBasis: Vec3[] = [];
    for (const other of activeOrdered) {
      if (other === travelTerm || refused.includes(other)) continue;
      for (const { g } of rowsOf(other, R)) {
        let gp = g;
        for (const q of otherBasis) gp = sub(gp, mul(q, dot(gp, q)));
        if (len(gp) > 1e-9) otherBasis.push(unit(gp));
      }
    }
    let freeT = tangent;
    for (const q of otherBasis) freeT = sub(freeT, mul(q, dot(freeT, q)));
    if (len(freeT) > 1e-6) { slides = Math.min(3, slides + 1); freeTravelTangent = unit(tangent); }
  }
  // Unblocked Screw mate keeps 1 coupled helical slide along its axis (unless non-screw mates fix it).
  const screwTerm = activeOrdered.find(x => x.mate.kind === 'screw' && !refused.includes(x));
  if (screwTerm && turns >= 1) {
    const screwAxis = unit((screwTerm.fixed as Cylinder).axis);
    const otherBasis: Vec3[] = [];
    for (const other of activeOrdered) {
      if (other.mate.kind === 'screw' || refused.includes(other)) continue;
      for (const { g } of rowsOf(other, R)) {
        let gp = g;
        for (const q of otherBasis) gp = sub(gp, mul(q, dot(gp, q)));
        if (len(gp) > 1e-9) otherBasis.push(unit(gp));
      }
    }
    let freeT = screwAxis;
    for (const q of otherBasis) freeT = sub(freeT, mul(q, dot(freeT, q)));
    if (len(freeT) > 1e-6) slides = Math.min(3, slides + 1);
  }
  const freeSlides = computeFreeSlideBasis(held, freeTravelTangent);
  return { R, t, problems, freedom: { turns, slides }, hinge, freeSlides, refATurns, movingScrewRot };
}

/** How far a pair of round faces' axes must be apart (outside each other; inside a hole, or flipped: the difference). */
function roundGap(term: Term): number {
  const f = term.fixed as Cylinder, m = term.moving as Cylinder;
  return (f.outer !== m.outer) !== !!term.mate.flip ? Math.abs(f.radius - m.radius) : f.radius + m.radius;
}

/**
 * Two round-to-round tangents on parallel axes, with both directions across them free: across the axes,
 * the shift Δ must lie on two circles (|Δ − qᵢ| = dᵢ, qᵢ the fixed axis less the moving one), so Δ is
 * where they cross — the crossing nearer no shift. Null when this case does not apply (the axes are not
 * parallel, or the linear mates already hold a direction across them).
 */
function placeWedge(first: Term, second: Term, R: Mat3, t: Vec3, held: Vec3[]): { t: Vec3 } | { why: string } | null {
  const f1 = first.fixed as Cylinder, f2 = second.fixed as Cylinder;
  if (len(cross(f1.axis, f2.axis)) > 1e-9) return null;
  const [e1, e2] = perpendiculars(f1.axis);
  // Both directions across the axes must be free of the linear mates.
  if (held.some(q => Math.abs(dot(q, e1)) > 1e-9 || Math.abs(dot(q, e2)) > 1e-9)) return null;
  const across = (v: Vec3): [number, number] => [dot(v, e1), dot(v, e2)];
  const q = [first, second].map(term => {
    const fixedAt = across((term.fixed as Cylinder).point), movingAt = across(add(apply(R, (term.moving as Cylinder).point), t));
    return [fixedAt[0] - movingAt[0], fixedAt[1] - movingAt[1]] as [number, number];
  });
  const d1 = roundGap(first), d2 = roundGap(second);
  const dx = q[1][0] - q[0][0], dy = q[1][1] - q[0][1], D = Math.hypot(dx, dy);
  if (D < 1e-12) {
    if (Math.abs(d1 - d2) > POS_TOL) return { why: `both put the same axis, ${fmtNum(d1)} and ${fmtNum(d2)} mm from it.` };
    return null; // the same circle twice: one tangent does
  }
  if (D > d1 + d2 + POS_TOL || D < Math.abs(d1 - d2) - POS_TOL) {
    return { why: `the two axes it touches are ${fmtNum(D)} mm apart, so it cannot be ${fmtNum(d1)} mm from one and ${fmtNum(d2)} mm from the other.` };
  }
  // The crossings of the two circles; the one needing the smaller shift.
  const along = (D * D + d1 * d1 - d2 * d2) / (2 * D), h = Math.sqrt(Math.max(0, d1 * d1 - along * along));
  const ux = dx / D, uy = dy / D, mx = q[0][0] + along * ux, my = q[0][1] + along * uy;
  const p1: [number, number] = [mx - h * uy, my + h * ux], p2: [number, number] = [mx + h * uy, my - h * ux];
  const shift = Math.hypot(...p1) <= Math.hypot(...p2) ? p1 : p2;
  held.push(e1, e2);
  return { t: add(t, add(mul(e1, shift[0]), mul(e2, shift[1]))) };
}

/**
 * Two round faces touching: the moving axis `want` = rA + rB from the fixed one (inside a hole, or flipped:
 * |rA − rB|). Across the fixed axis that is a circle; the move goes to its nearest point, along the
 * directions the linear mates (`held`, orthonormal) leave free. Once placed, both directions across the
 * axis are held for later ones.
 */
function placeRound(term: Term, R: Mat3, t: Vec3, held: Vec3[]): { t: Vec3; holds: number } | { range: string; want: number } {
  const f = term.fixed as Cylinder, m = term.moving as Cylinder;
  const inside = (f.outer !== m.outer) !== !!term.mate.flip, want = inside ? Math.abs(f.radius - m.radius) : f.radius + m.radius;
  const [e1, e2] = perpendiculars(f.axis);
  const off = sub(add(apply(R, m.point), t), f.point), x: [number, number] = [dot(off, e1), dot(off, e2)];
  // The free directions (the complement of what is held), and what each does across the axis.
  const freeDirs: Vec3[] = [];
  for (const e of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]) {
    let v = e;
    for (const q of [...held, ...freeDirs]) v = sub(v, mul(q, dot(v, q)));
    if (len(v) > 1e-9) freeDirs.push(unit(v));
  }
  const G = freeDirs.map(fd => [dot(fd, e1), dot(fd, e2)] as [number, number]);
  // G Gᵀ (2 × 2): its rank is how many directions across the axis are free.
  const a = G.reduce((s, g) => s + g[0] * g[0], 0), b = G.reduce((s, g) => s + g[0] * g[1], 0), c = G.reduce((s, g) => s + g[1] * g[1], 0);
  const det = a * c - b * b, norm2 = Math.hypot(x[0], x[1]);
  const lockAfter = () => { held.push(...[e1, e2].map(e => { let v = e; for (const q of held) v = sub(v, mul(q, dot(v, q))); return v; }).filter(v => len(v) > 1e-9).map(unit)); };
  const moveBy = (s: [number, number], inv: [number, number, number]): Vec3 => {
    // The smallest move making the shift s across the axis: Δ = Σ fᵢ (Gᵢ · (G Gᵀ)⁺ s).
    const y: [number, number] = [inv[0] * s[0] + inv[1] * s[1], inv[1] * s[0] + inv[2] * s[1]];
    return freeDirs.reduce((acc, fd, i) => add(acc, mul(fd, G[i][0] * y[0] + G[i][1] * y[1])), [0, 0, 0] as Vec3);
  };
  if (det > 1e-12) {
    // Free across the axis: straight out (or in) to the circle; from the axis itself, along the first direction across.
    const dir: [number, number] = norm2 > 1e-12 ? [x[0] / norm2, x[1] / norm2] : [1, 0];
    const target: [number, number] = [dir[0] * want, dir[1] * want];
    const tt = add(t, moveBy([target[0] - x[0], target[1] - x[1]], [c / det, -b / det, a / det]));
    lockAfter(); return { t: tt, holds: 1 };
  }
  if (a + c > 1e-12) {
    // One direction g across the axis: |x + λ g| = want, the smaller λ.
    const gl = Math.sqrt(a + c), g: [number, number] = [Math.sqrt(a) / gl, (b >= 0 ? 1 : -1) * Math.sqrt(c) / gl];
    const xg = x[0] * g[0] + x[1] * g[1], perp = Math.abs(x[0] * g[1] - x[1] * g[0]), disc = want * want - perp * perp;
    if (disc < -POS_TOL * want * 2) return { range: `at least ${fmtNum(perp)} mm`, want };
    const root = Math.sqrt(Math.max(0, disc)), l1 = -xg + root, l2 = -xg - root, lambda = Math.abs(l1) <= Math.abs(l2) ? l1 : l2;
    const s2 = a + c; // G Gᵀ = s2 g gᵀ: its pseudo-inverse on g is g gᵀ / s2
    const tt = add(t, moveBy([lambda * g[0], lambda * g[1]], [g[0] * g[0] / s2, g[0] * g[1] / s2, g[1] * g[1] / s2]));
    lockAfter(); return { t: tt, holds: 1 };
  }
  if (Math.abs(norm2 - want) > POS_TOL) return { range: `exactly ${fmtNum(norm2)} mm`, want };
  return { t, holds: 0 };
}

type Cylinder = Extract<MateFace, { kind: 'cylinder' }>;
type Plane = Extract<MateFace, { kind: 'plane' }>;
/** Whether a flat mate's normals face the same way: flip, or the reverse when an origin plane is involved. */
/** A frame, not a face of a B-rep: a part's origin planes, or a datum of its locked references (A6.3, O75) — no material side. */
export const frameFace = (name: string) => name.startsWith('origin:') || name.startsWith('datum:');
export const planesAligned = (m: Mate) => !!m.flip !== (frameFace(m.a.face) || frameFace(m.b.face));
/** The direction a mate turns: flat faces opposed (flip: the same way), axes the same way (flip: reversed). */
function directionOf(t: Term): { u: Vec3; v: Vec3 } {
  if (t.mate.kind === 'slot') return { u: (t.moving as Cylinder).axis, v: mul(t.slotAxis!, t.mate.flip ? -1 : 1) };
  if (t.fixed.kind === 'plane' && t.moving.kind === 'plane') return { u: t.moving.normal, v: planesAligned(t.mate) ? t.fixed.normal : mul(t.fixed.normal, -1) };
  return { u: (t.moving as Cylinder).axis, v: mul((t.fixed as Cylinder).axis, (t.mate.kind === 'concentric' || t.mate.kind === 'screw') && t.mate.flip ? -1 : 1) };
}
/** A tangent between two round faces (parallel axes a sum or a difference of radii apart). */
const roundPair = (t: Term) => t.mate.kind === 'tangent' && t.fixed.kind === 'cylinder' && t.moving.kind === 'cylinder';
/** The linear conditions g·t = h a mate puts on the move t, once the rotation R is known. */
function rowsOf(term: Term, R: Mat3): { g: Vec3; h: number }[] {
  const f = term.fixed, m = term.moving;
  if (term.mate.kind === 'angle') return [];
  if (term.mate.kind === 'path') {
    const target = term.pathSample!.point;
    return ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).map(e => ({ g: e, h: dot(e, target) - dot(e, apply(R, m.point)) }));
  }
  if (term.mate.kind === 'slot') {
    const target = term.slotSample!.point;
    return perpendiculars(term.slotAxis!).map(e => ({ g: e, h: dot(e, target) - dot(e, apply(R, m.point)) }));
  }
  if (term.mate.kind === 'screw') {
    const u = unit((f as Cylinder).axis);
    return [
      ...perpendiculars(u).map(e => ({ g: e, h: dot(e, f.point) - dot(e, apply(R, m.point)) })),
      { g: u, h: dot(u, f.point) + (term.screwAxialMm ?? 0) - dot(u, apply(R, m.point)) },
    ];
  }
  if (term.mate.kind === 'fastened' || term.mate.kind === 'universal') return ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).map(e => ({ g: e, h: dot(e, f.point) - dot(e, apply(R, m.point)) }));
  if (term.mate.kind === 'tangent') {
    // The axis a radius off the face: in front of it (flip: behind).
    const side = term.mate.flip ? -1 : 1;
    if (f.kind === 'plane' && (m.kind === 'cylinder' || m.kind === 'sphere')) return [{ g: f.normal, h: dot(f.normal, f.point) + side * m.radius - dot(f.normal, apply(R, m.point)) }];
    if ((f.kind === 'cylinder' || f.kind === 'sphere') && m.kind === 'plane') { const n = apply(R, m.normal); return [{ g: n, h: dot(n, f.point) - side * f.radius - dot(n, apply(R, m.point)) }]; }
    return []; // two round faces: not linear, placed after the linear mates (placeRound)
  }
  if (f.kind === 'plane' && m.kind === 'plane') {
    const d = term.mate.kind === 'distance' ? term.mate.distance ?? 0 : 0;
    return [{ g: f.normal, h: dot(f.normal, f.point) + d - dot(f.normal, apply(R, m.point)) }];
  }
  // Two spheres' centres together, in all three directions.
  if (f.kind === 'sphere') return ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).map(e => ({ g: e, h: dot(e, f.point) - dot(e, apply(R, m.point)) }));
  // The moving axis point on the fixed axis: no offset across it, in two directions.
  return perpendiculars((f as Cylinder).axis).map(e => ({ g: e, h: dot(e, f.point) - dot(e, apply(R, m.point)) }));
}

/** An orthonormal frame (as matrix columns) from a first direction and a second one not parallel to it. */
function orthoFrame(a: Vec3, b: Vec3): Mat3 {
  const e1 = unit(a), e2 = unit(sub(b, mul(e1, dot(b, e1)))), e3 = cross(e1, e2);
  return fromColumns(e1, e2, e3);
}
/** Two unit directions perpendicular to a unit axis and to each other (exact for axis-aligned axes). */
function perpendiculars(a: Vec3): [Vec3, Vec3] {
  const pref: Vec3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e1 = unit(sub(pref, mul(a, dot(pref, a))));
  return [e1, cross(a, e1)];
}

