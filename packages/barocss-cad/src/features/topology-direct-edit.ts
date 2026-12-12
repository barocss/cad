// Topology-Changing Local Face Move / Tilt / Draft with Automatic Un-Fillet -> Edit -> Re-Fillet Loop (#3487).
// Supports history-free and imported STEP solids, local mold draft around a neutral plane,
// topology-changing face merge/split via exact analytic Boolean push-pull fallback,
// graceful best-effort vs strict re-filleting, and non-destructive live preview for Studio Direct Gizmos.
import { finishBrepEdges } from '../blend/edge-finish.js';
import { booleanAnalytic, faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { checkBrep, type Brep, type BrepCheckReport, type BrepEdge, type BrepFace } from '../brep/brep-core.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { extrudeProfileWithHoles } from '../brep/brep-sweep.js';
import { transformBrep } from '../brep/brep-transform.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { kernelRefusal, type KernelDiagnostic } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Point } from '../types.js';
import {
  deleteFacesAndHeal,
  directMoveFaces,
  recognizeDirectFeatures,
  type DirectMoveFaceSpec,
  type ReblendBlendRecord,
} from './direct-modeling.js';
import type { ProfileSegmentInput, XY } from './extruded-profile-solid.js';
import { transformFaceBrep } from './transform-face.js';

const SOURCE = 'topology-direct-edit';

export type TopologyDirectFaceSpec =
  | DirectMoveFaceSpec
  | {
      readonly faces: readonly string[];
      readonly mode: 'draft';
      /** Mold pull direction (unitized internally); positive draftAngleDeg narrows the solid along +pullDirection. */
      readonly pullDirection: Point;
      /** Neutral parting plane whose intersection with each drafted face remains stationary. */
      readonly neutralPlane: { readonly origin: Point; readonly normal: Point };
      /** Signed draft angle in degrees (typically 0.5°..30°; must lie in (-60, 60) and be nonzero). */
      readonly draftAngleDeg: number;
    };

export type TopologyChangeKind =
  | 'none'
  | 'boolean-union-merge'
  | 'boolean-difference-split'
  | 'multi-face-draft';

export interface TopologyDirectEditOptions {
  readonly id?: string;
  /** Automatically un-fillet/un-chamfer attached blends before editing and re-apply them afterward (default: true). */
  readonly autoReblend?: boolean;
  /**
   * `'strict'` (default): throw structured `BarocssError` with `KernelDiagnostic` if any recorded blend fails to re-apply.
   * `'best-effort'`: keep the valid sharp/partially-reblended solid and return structured diagnostics for skipped blends.
   */
  readonly reblendPolicy?: 'strict' | 'best-effort';
  /** Allow exact analytic Boolean push-pull fallback when a planar face crosses or merges into adjacent topology (default: true). */
  readonly allowTopologyChange?: boolean;
  /** Override continuity when restoring fillets ('G1' circular vs 'G2' curvature-continuous). */
  readonly continuityOverride?: 'G1' | 'G2';
  /** Tension in (0, 1) for G2 rolling-ball fillet restoration (default: 0.5). */
  readonly g2Tension?: number;
  /** Optional explicit recognized blend IDs to unblend/reblend; defaults to all blends touching moved faces. */
  readonly blendFeatureIds?: readonly string[];
}

export interface ReblendFailureRecord {
  readonly blend: ReblendBlendRecord;
  readonly reason: 'edge-lost' | 'reblend-geometry-failed';
  readonly diagnostic: KernelDiagnostic;
}

export interface TopologyDirectEditResult {
  readonly brep: Brep;
  readonly sharpEditedBrep: Brep;
  readonly operation: 'topology-direct-edit';
  readonly topologyChanged: boolean;
  readonly topologyChangeKind: TopologyChangeKind;
  readonly unblendedBlends: readonly ReblendBlendRecord[];
  readonly reblendedEdgeNames: readonly string[];
  readonly restoredContinuities: readonly ('G1' | 'G2' | 'chamfer')[];
  readonly failedReblends: readonly ReblendFailureRecord[];
  readonly diagnostics: readonly KernelDiagnostic[];
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
}

export interface TopologyDirectPreviewResult {
  readonly valid: boolean;
  readonly canCommitStrict: boolean;
  readonly topologyChanged: boolean;
  readonly topologyChangeKind: TopologyChangeKind;
  readonly previewBrep: Brep | null;
  readonly sharpFallbackBrep: Brep | null;
  readonly unblendedBlends: readonly ReblendBlendRecord[];
  readonly reblendedEdgeNames: readonly string[];
  readonly failedReblends: readonly ReblendFailureRecord[];
  readonly diagnostics: readonly KernelDiagnostic[];
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport | null;
}

function topoDirectFail(
  code: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY' | 'CAPABILITY',
  message: string,
  diagnostic: KernelDiagnostic,
): never {
  throw kernelRefusal(SOURCE, code, `[${code}] ${message}`, undefined, diagnostic);
}

function topoNormalizeNames(brep: Brep): Brep {
  const needsFaces = brep.faces.some(f => !f.name);
  const needsEdges = brep.edges.some(e => !e.name);
  if (!needsFaces && !needsEdges) return brep;
  return {
    ...brep,
    faces: needsFaces
      ? brep.faces.map((f, i) => (f.name ? f : { ...f, name: f.id.split('/').pop() ?? `topo_face_${i}` }))
      : brep.faces,
    edges: needsEdges
      ? brep.edges.map((e, i) => (e.name ? e : { ...e, name: e.id.split('/').pop() ?? `topo_edge_${i}` }))
      : brep.edges,
  };
}

function topoFaceLabel(f: BrepFace): string {
  return f.name ?? (f.id.split('/').pop() ?? f.id);
}

function topoBodyScale(brep: Brep): number {
  let maxC = 1;
  for (const v of brep.vertices) {
    for (let k = 0; k < 3; k++) maxC = Math.max(maxC, Math.abs(v.point[k]));
  }
  return maxC;
}

function topoSafeVolume(brep: Brep): number {
  try {
    return brepMassProperties(brep, 1).volume;
  } catch {
    return 0;
  }
}

function topoSolve3(rows: readonly [Point, Point, Point], b: readonly [number, number, number]): Point | null {
  const c0 = cross(rows[1], rows[2]);
  const det = dot(rows[0], c0);
  if (Math.abs(det) < 1e-12) return null;
  const c1 = cross(rows[2], rows[0]);
  const c2 = cross(rows[0], rows[1]);
  return scale(add(add(scale(c0, b[0]), scale(c1, b[1])), scale(c2, b[2])), 1 / det);
}

function topoRotateVec(v: Point, axisUnit: Point, angleDeg: number): Point {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const kDotV = dot(axisUnit, v);
  const kCrossV = cross(axisUnit, v);
  return add(
    add(scale(v, c), scale(kCrossV, s)),
    scale(axisUnit, kDotV * (1 - c)),
  );
}

function topoBuildNeighborMap(brep: Brep): Map<string, Set<string>> {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const map = new Map<string, Set<string>>();
  for (const f of brep.faces) {
    const nbs = new Set<string>();
    for (const lid of f.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const co = coedgeById.get(cid);
        if (!co?.twin) continue;
        const tw = coedgeById.get(co.twin);
        if (!tw) continue;
        const otherFace = loopById.get(tw.loop)?.face;
        if (otherFace && otherFace !== f.id) nbs.add(otherFace);
      }
    }
    map.set(f.id, nbs);
  }
  return map;
}

function topoFindFaceByNameOrLabel(brep: Brep, name: string): BrepFace | null {
  const exact = brep.faces.find(f => f.name === name || f.id === name || topoFaceLabel(f) === name);
  if (exact) return exact;
  return brep.faces.find(f => (f.name ?? '').split('#')[0] === name) ?? null;
}

function topoFindFaceByNameOrNormal(
  brep: Brep,
  scaleMM: number,
  targetName: string,
  targetNormal: Point,
  excludeId?: string,
): BrepFace | null {
  const byName = brep.faces.find(
    f => f.id !== excludeId && (f.name === targetName || f.id === targetName || topoFaceLabel(f) === targetName),
  );
  if (byName) return byName;
  let best: BrepFace | null = null;
  let bestDot = 0.96;
  for (const f of brep.faces) {
    if (f.id === excludeId) continue;
    try {
      const g = faceGeometry(f, scaleMM);
      if (g.kind === 'plane') {
        const d = dot(g.n, targetNormal);
        if (d > bestDot) {
          bestDot = d;
          best = f;
        }
      }
    } catch {
      // skip non-analytic
    }
  }
  return best;
}

function topoCollectFaceEdgeIds(
  brep: Brep,
  face: BrepFace,
): Set<string> {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const out = new Set<string>();
  for (const lid of face.loops) {
    const lp = loopById.get(lid);
    if (!lp) continue;
    for (const cid of lp.coedges) {
      const co = coedgeById.get(cid);
      if (co) out.add(co.edge);
    }
  }
  return out;
}

function topoFindSharedSharpEdge(
  brep: Brep,
  supportNames: readonly [string, string],
  expectedNormals: readonly [Point, Point],
): string | null {
  const scaleMM = topoBodyScale(brep);
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const faceA = topoFindFaceByNameOrNormal(brep, scaleMM, supportNames[0], expectedNormals[0]);
  if (!faceA) return null;
  const faceB = topoFindFaceByNameOrNormal(brep, scaleMM, supportNames[1], expectedNormals[1], faceA.id);
  if (!faceB) return null;

  const edgesA = topoCollectFaceEdgeIds(brep, faceA);
  for (const eid of topoCollectFaceEdgeIds(brep, faceB)) {
    if (edgesA.has(eid)) {
      const ed = edgeById.get(eid);
      if (ed) return ed.name ?? ed.id;
    }
  }
  return null;
}

function topoExtractPlanarOuterLoop2D(
  brep: Brep,
  face: BrepFace,
  plane: Extract<FaceGeometry, { kind: 'plane' }>,
): {
  readonly uAxis: Point;
  readonly vAxis: Point;
  readonly origin: Point;
  readonly segments: ProfileSegmentInput[];
} | null {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));

  const outerLoop = face.loops.map(lid => loopById.get(lid)!).find(l => l.kind === 'outer');
  if (!outerLoop || outerLoop.coedges.length < 3) return null;

  const n = unit(plane.n);
  const uAxis = unit(Math.abs(n[0]) < 0.9 ? cross([1, 0, 0], n) : cross([0, 1, 0], n));
  const vAxis = unit(cross(n, uAxis));
  const origin = plane.o;

  const pts2D: XY[] = [];
  for (const cid of outerLoop.coedges) {
    const co = coedgeById.get(cid);
    if (!co) return null;
    const ed = edgeById.get(co.edge);
    if (!ed) return null;
    const [t0, t1] = curveDomain(ed.curve);
    const steps = ed.curve.degree === 1 && ed.curve.controlPoints.length === 2 ? 1 : 12;
    for (let s = 0; s < steps; s++) {
      const u = co.sense === 'forward' ? t0 + ((t1 - t0) * s) / steps : t1 - ((t1 - t0) * s) / steps;
      const p = evaluateCurve(ed.curve, u);
      const d = sub(p, origin);
      const xy: XY = [dot(d, uAxis), dot(d, vAxis)];
      if (pts2D.length === 0 || Math.hypot(xy[0] - pts2D[pts2D.length - 1][0], xy[1] - pts2D[pts2D.length - 1][1]) > 1e-5) {
        pts2D.push(xy);
      }
    }
  }
  if (pts2D.length >= 2 && Math.hypot(pts2D[0][0] - pts2D[pts2D.length - 1][0], pts2D[0][1] - pts2D[pts2D.length - 1][1]) <= 1e-5) {
    pts2D.pop();
  }
  if (pts2D.length < 3) return null;

  const segments: ProfileSegmentInput[] = pts2D.map(start => ({ kind: 'line', start }));
  return { uAxis, vAxis, origin, segments };
}

function topoApplyBooleanPlanarMove(
  sharpBrep: Brep,
  faceNames: readonly string[],
  signedDistMM: number,
  opId: string,
): { readonly brep: Brep; readonly kind: 'boolean-union-merge' | 'boolean-difference-split' } {
  const scaleMM = topoBodyScale(sharpBrep);
  const absDist = Math.abs(signedDistMM);
  if (!(absDist > 1e-4)) {
    topoDirectFail('PARAMETER', 'topology-changing face move requires a nonzero displacement', {
      diagnosticCode: 'DIRECT_EDIT_INVALID_DIMENSION',
      measured: signedDistMM,
      unit: 'mm',
      recoveryHint: 'Provide a nonzero move distance.',
    });
  }

  let current = sharpBrep;
  const isUnion = signedDistMM > 0;
  const pad = Math.min(0.25, Math.max(0.05, 0.05 * absDist));

  for (let i = 0; i < faceNames.length; i++) {
    const face = topoFindFaceByNameOrLabel(current, faceNames[i]);
    if (!face) continue;
    const g = faceGeometry(face, scaleMM);
    if (g.kind !== 'plane') {
      topoDirectFail('CAPABILITY', `topology-changing Boolean move requires planar face (got ${g.kind})`, {
        diagnosticCode: 'DIRECT_EDIT_TOPOLOGY_FALLBACK_UNSUPPORTED',
        recoveryHint: 'Select a planar face for topology-changing push/pull.',
      });
    }
    const loopInfo = topoExtractPlanarOuterLoop2D(current, face, g);
    if (!loopInfo) {
      topoDirectFail('GEOMETRY', `could not extract outer loop for face "${faceNames[i]}"`, {
        diagnosticCode: 'DIRECT_EDIT_TOPOLOGY_FALLBACK_FAILED',
        recoveryHint: 'Verify that the selected face has a closed planar outer loop.',
      });
    }

    const fromZ = isUnion ? -pad : -absDist;
    const height = absDist + pad;
    const localPrism = extrudeProfileWithHoles({
      id: `${opId}_prism_${i}`,
      outer: loopInfo.segments,
      from: fromZ,
      height,
    });
    const u = loopInfo.uAxis;
    const v = loopInfo.vAxis;
    const n = unit(g.n);
    const worldPrism = transformBrep(localPrism, {
      matrix: [u[0], v[0], n[0], u[1], v[1], n[1], u[2], v[2], n[2]],
      offset: [loopInfo.origin[0], loopInfo.origin[1], loopInfo.origin[2]],
    });

    current = booleanAnalytic(current, worldPrism, isUnion ? 'union' : 'difference', {
      id: `${opId}_bool_${i}`,
    });
  }

  const chk = checkBrep(current, { strict: true });
  if (!chk.valid) {
    topoDirectFail('GEOMETRY', `topology-changing Boolean move failed strict B-Rep check (${chk.issues[0] ?? 'non-manifold'})`, {
      diagnosticCode: 'DIRECT_EDIT_TOPOLOGY_FALLBACK_FAILED',
      recoveryHint: 'Reduce displacement so the face does not completely eliminate the solid body.',
    });
  }
  const vol = topoSafeVolume(current);
  if (!(vol > 1e-6)) {
    topoDirectFail('GEOMETRY', 'topology-changing move eliminated the solid body', {
      diagnosticCode: 'DIRECT_EDIT_BODY_COLLAPSED',
      measured: vol,
      recoveryHint: 'Reduce the inward pull distance so positive solid volume remains.',
    });
  }

  return {
    brep: topoNormalizeNames(current),
    kind: isUnion ? 'boolean-union-merge' : 'boolean-difference-split',
  };
}

function topoApplyLocalDraft(
  sharpBrep: Brep,
  spec: Extract<TopologyDirectFaceSpec, { mode: 'draft' }>,
  opId: string,
): { readonly brep: Brep; readonly updatedNormals: Map<string, Point> } {
  const angleDeg = spec.draftAngleDeg;
  if (!(Number.isFinite(angleDeg) && Math.abs(angleDeg) > 1e-4 && Math.abs(angleDeg) < 60)) {
    topoDirectFail('PARAMETER', `draftAngleDeg (${angleDeg}°) must be nonzero and within (-60°, 60°)`, {
      diagnosticCode: 'DIRECT_EDIT_INVALID_DIMENSION',
      measured: angleDeg,
      limit: 60,
      unit: 'deg',
      recoveryHint: 'Specify a draft angle between -59° and +59° (typically 1° to 10°).',
    });
  }
  const pullLen = len(spec.pullDirection);
  const neutralLen = len(spec.neutralPlane.normal);
  if (!(pullLen > 1e-9) || !(neutralLen > 1e-9)) {
    topoDirectFail('PARAMETER', 'draft requires nonzero pullDirection and neutralPlane.normal', {
      diagnosticCode: 'DIRECT_EDIT_INVALID_DIMENSION',
      recoveryHint: 'Provide unit/nonzero pullDirection and neutralPlane.normal vectors.',
    });
  }
  const pullUnit = scale(spec.pullDirection, 1 / pullLen);
  let neutralN = scale(spec.neutralPlane.normal, 1 / neutralLen);
  if (dot(neutralN, pullUnit) < 0) neutralN = scale(neutralN, -1);

  let current = sharpBrep;
  const updatedNormals = new Map<string, Point>();
  const scaleMM = topoBodyScale(current);

  for (let i = 0; i < spec.faces.length; i++) {
    const faceName = spec.faces[i];
    const face = topoFindFaceByNameOrLabel(current, faceName);
    if (!face) {
      topoDirectFail('SELECTION', `draft face "${faceName}" not found`, {
        diagnosticCode: 'DIRECT_EDIT_FEATURE_NOT_FOUND',
        recoveryHint: 'Pass valid planar face names on the solid.',
      });
    }
    const g = faceGeometry(face, scaleMM);
    if (g.kind !== 'plane') {
      topoDirectFail('CAPABILITY', `draft face "${faceName}" must be planar (got ${g.kind})`, {
        diagnosticCode: 'DIRECT_EDIT_DRAFT_UNSUPPORTED_FACE',
        recoveryHint: 'Select planar side walls for local face draft.',
      });
    }
    const hingeRaw = cross(neutralN, g.n);
    if (len(hingeRaw) < 1e-4) {
      topoDirectFail('GEOMETRY', `draft face "${faceName}" is parallel to the neutral plane`, {
        diagnosticCode: 'DIRECT_EDIT_DRAFT_PARALLEL_FACE',
        location: g.o,
        recoveryHint: 'Select side faces that intersect the neutral parting plane.',
      });
    }
    let axis = unit(hingeRaw);
    // Orient rotation axis so positive draftAngleDeg tilts face normal toward +pullUnit (narrowing along +pullUnit).
    if (dot(cross(axis, g.n), pullUnit) < 0) {
      axis = scale(axis, -1);
    }
    const pivot = topoSolve3(
      [g.n, neutralN, axis],
      [dot(g.n, g.o), dot(neutralN, spec.neutralPlane.origin), dot(axis, g.o)],
    );
    if (!pivot) {
      topoDirectFail('GEOMETRY', `could not compute neutral-plane hinge line for face "${faceName}"`, {
        diagnosticCode: 'DIRECT_EDIT_DRAFT_PARALLEL_FACE',
        location: g.o,
        recoveryHint: 'Verify that the neutral plane intersects the selected face cleanly.',
      });
    }

    const rotatedN = unit(topoRotateVec(g.n, axis, angleDeg));
    try {
      current = topoNormalizeNames(
        transformFaceBrep(
          current,
          { faces: [topoFaceLabel(face)], mode: 'rotate', pivot, axis, angle: angleDeg },
          `${opId}_draft_${i}`,
        ),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      topoDirectFail('GEOMETRY', `local draft failed on face "${faceName}" at ${angleDeg}° (${msg})`, {
        diagnosticCode: 'DIRECT_EDIT_DRAFT_DEGENERATE',
        measured: angleDeg,
        unit: 'deg',
        location: pivot,
        recoveryHint: 'Reduce the draft angle so adjacent faces do not collapse or invert.',
      });
    }
    updatedNormals.set(faceName, rotatedN);
    updatedNormals.set(topoFaceLabel(face), rotatedN);
  }

  return { brep: current, updatedNormals };
}

function topoCollectAttachedBlends(
  working: Brep,
  movedNames: ReadonlySet<string>,
  options: TopologyDirectEditOptions,
): ReblendBlendRecord[] {
  const scaleMM = topoBodyScale(working);
  const faceById = new Map(working.faces.map(f => [f.id, f]));
  const neighbors = topoBuildNeighborMap(working);
  const rec = recognizeDirectFeatures(working);
  const explicitSet = options.blendFeatureIds ? new Set(options.blendFeatureIds) : null;

  const records: ReblendBlendRecord[] = [];
  for (const feat of rec.features) {
    if (feat.kind !== 'fillet' && feat.kind !== 'chamfer') continue;
    if (feat.supportFaceNames.length !== 2) continue;

    const touchedNames = new Set<string>(feat.supportFaceNames);
    for (const fid of feat.faceIds) {
      for (const nbId of neighbors.get(fid) ?? []) {
        const nbFace = faceById.get(nbId);
        if (nbFace) touchedNames.add(topoFaceLabel(nbFace));
      }
    }
    const touchesMoved = [...movedNames].some(mn => touchedNames.has(mn));
    if (explicitSet ? !explicitSet.has(feat.id) : !touchesMoved) continue;

    const sup0 = topoFindFaceByNameOrLabel(working, feat.supportFaceNames[0]);
    const sup1 = topoFindFaceByNameOrLabel(working, feat.supportFaceNames[1]);
    if (!sup0 || !sup1) continue;
    const g0 = faceGeometry(sup0, scaleMM);
    const g1 = faceGeometry(sup1, scaleMM);
    if (g0.kind !== 'plane' || g1.kind !== 'plane') continue;

    const sizeMM = feat.kind === 'fillet' ? (feat.radiusMM ?? 0) : (feat.widthMM ?? 0);
    if (!(sizeMM > 1e-4)) continue;

    records.push({
      featureId: feat.id,
      kind: feat.kind,
      continuity: feat.kind === 'fillet' ? (options.continuityOverride ?? feat.continuity ?? 'G1') : 'G1',
      sizeMM,
      supportFaceNames: [feat.supportFaceNames[0], feat.supportFaceNames[1]],
      supportNormals: [g0.n, g1.n],
      faceNames: [...feat.faceNames],
      ...(feat.convexity ? { convexity: feat.convexity } : {}),
    });
  }
  return records;
}

/**
 * Executes a topology-aware local face Move / Offset / Tilt (Rotate) / Draft with automatic
 * Un-Fillet -> Edit -> Re-Fillet loop, analytic Boolean topology-change fallback (merge/split),
 * and structured `KernelDiagnostic` reporting when blends cannot be re-applied after extreme edits.
 */
export function applyTopologyDirectFaceEdit(
  input: Brep,
  spec: TopologyDirectFaceSpec,
  options: TopologyDirectEditOptions = {},
): TopologyDirectEditResult {
  const opId = options.id ?? 'topology_direct_edit';
  const autoReblend = options.autoReblend ?? true;
  const reblendPolicy = options.reblendPolicy ?? 'strict';
  const allowTopologyChange = options.allowTopologyChange ?? true;
  const g2Tension = options.g2Tension ?? 0.5;

  if (!(Number.isFinite(g2Tension) && g2Tension > 0 && g2Tension < 1)) {
    topoDirectFail('PARAMETER', `g2Tension (${g2Tension}) must lie in (0, 1)`, {
      diagnosticCode: 'DIRECT_EDIT_INVALID_DIMENSION',
      measured: g2Tension,
      limit: 1,
      recoveryHint: 'Specify g2Tension strictly between 0 and 1 (e.g. 0.5).',
    });
  }
  if (!spec.faces || spec.faces.length === 0) {
    topoDirectFail('SELECTION', 'applyTopologyDirectFaceEdit requires at least one target face', {
      diagnosticCode: 'DIRECT_EDIT_FEATURE_NOT_FOUND',
      recoveryHint: 'Select one or more faces to move, tilt, or draft.',
    });
  }

  const working = topoNormalizeNames(input);
  const volBefore = topoSafeVolume(working);

  // Resolve target face labels on normalized solid
  const resolvedMovedNames = new Set<string>();
  for (const name of spec.faces) {
    const f = topoFindFaceByNameOrLabel(working, name);
    if (!f) {
      topoDirectFail('SELECTION', `target face "${name}" not found on solid`, {
        diagnosticCode: 'DIRECT_EDIT_FEATURE_NOT_FOUND',
        recoveryHint: 'Pass valid face names from the solid.',
      });
    }
    resolvedMovedNames.add(topoFaceLabel(f));
  }
  const targetFaceNames = [...resolvedMovedNames];

  // Step 1: Identify & un-fillet / un-chamfer attached blends
  const unblendedBlends: ReblendBlendRecord[] = autoReblend
    ? topoCollectAttachedBlends(working, resolvedMovedNames, options)
    : [];

  let sharpBrep = working;
  for (let i = 0; i < unblendedBlends.length; i++) {
    const b = unblendedBlends[i];
    try {
      const unb = deleteFacesAndHeal(sharpBrep, b.faceNames, {
        id: `${opId}_unblend_${i}`,
        expandCoaxial: false,
      });
      sharpBrep = topoNormalizeNames(unb.brep);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      topoDirectFail('GEOMETRY', `failed to unblend attached ${b.kind} "${b.featureId}" before face edit (${msg})`, {
        diagnosticCode: 'DIRECT_EDIT_UNHEALABLE_JUNCTION',
        recoveryHint: 'Unblend intersecting corner blends manually or disable autoReblend.',
      });
    }
  }

  // Step 2: Execute the local face edit (Offset / Translate / Rotate / Draft), with Boolean topology-change fallback
  let sharpEditedBrep: Brep;
  let topologyChanged = false;
  let topologyChangeKind: TopologyChangeKind = 'none';
  const updatedNormals = new Map<string, Point>();

  if (spec.mode === 'draft') {
    const draftRes = topoApplyLocalDraft(sharpBrep, { ...spec, faces: targetFaceNames }, opId);
    sharpEditedBrep = draftRes.brep;
    for (const [k, v] of draftRes.updatedNormals) updatedNormals.set(k, v);
    if (targetFaceNames.length > 1) {
      topologyChangeKind = 'multi-face-draft';
    }
  } else {
    const normalizedSpec: DirectMoveFaceSpec = { ...spec, faces: targetFaceNames };
    if (spec.mode === 'rotate') {
      const rotAxis = unit(spec.axis);
      const scaleMM = topoBodyScale(sharpBrep);
      for (const fn of targetFaceNames) {
        const f = topoFindFaceByNameOrLabel(sharpBrep, fn);
        if (f) {
          const g = faceGeometry(f, scaleMM);
          if (g.kind === 'plane') {
            updatedNormals.set(fn, unit(topoRotateVec(g.n, rotAxis, spec.angleDeg)));
          }
        }
      }
    }

    try {
      const moved = directMoveFaces(sharpBrep, normalizedSpec, `${opId}_move`);
      sharpEditedBrep = topoNormalizeNames(moved.brep);
    } catch (directErr) {
      if (!allowTopologyChange || spec.mode === 'rotate') {
        const msg = directErr instanceof Error ? directErr.message : String(directErr);
        topoDirectFail('GEOMETRY', `local face ${spec.mode} failed (${msg})`, {
          diagnosticCode: 'DIRECT_EDIT_FACE_TRANSFORM_FAILED',
          recoveryHint: allowTopologyChange
            ? 'Reduce rotation angle so adjacent faces do not invert or collapse.'
            : 'Enable allowTopologyChange: true to allow Boolean merge/split across adjacent topology.',
        });
      }

      // Compute signed normal displacement for planar Boolean push-pull fallback
      const scaleMM = topoBodyScale(sharpBrep);
      const firstFace = topoFindFaceByNameOrLabel(sharpBrep, targetFaceNames[0]);
      const firstGeo = firstFace ? faceGeometry(firstFace, scaleMM) : null;
      if (!firstGeo || firstGeo.kind !== 'plane') {
        const msg = directErr instanceof Error ? directErr.message : String(directErr);
        topoDirectFail('GEOMETRY', `local face ${spec.mode} failed on non-planar face (${msg})`, {
          diagnosticCode: 'DIRECT_EDIT_TOPOLOGY_FALLBACK_UNSUPPORTED',
          recoveryHint: 'Topology-changing push/pull fallback supports planar faces.',
        });
      }
      const signedDist = spec.mode === 'offset'
        ? spec.distanceMM
        : dot(spec.offset, firstGeo.n);

      const boolRes = topoApplyBooleanPlanarMove(sharpBrep, targetFaceNames, signedDist, `${opId}_topo`);
      sharpEditedBrep = boolRes.brep;
      topologyChanged = true;
      topologyChangeKind = boolRes.kind;
    }
  }

  // Step 3: Re-apply recorded blends onto the edited sharp solid
  let currentBrep = sharpEditedBrep;
  const reblendedEdgeNames: string[] = [];
  const restoredContinuities: ('G1' | 'G2' | 'chamfer')[] = [];
  const failedReblends: ReblendFailureRecord[] = [];
  const diagnostics: KernelDiagnostic[] = [];

  for (let i = 0; i < unblendedBlends.length; i++) {
    const b = unblendedBlends[i];
    const expN0 = updatedNormals.get(b.supportFaceNames[0]) ?? b.supportNormals[0];
    const expN1 = updatedNormals.get(b.supportFaceNames[1]) ?? b.supportNormals[1];
    const edgeName = topoFindSharedSharpEdge(currentBrep, b.supportFaceNames, [expN0, expN1]);

    if (!edgeName) {
      const diag: KernelDiagnostic = {
        diagnosticCode: 'DIRECT_EDIT_TOPOLOGY_CHANGED_EDGE_LOST',
        measured: b.sizeMM,
        unit: 'mm',
        recoveryHint: `Support faces [${b.supportFaceNames.join(', ')}] no longer share a sharp edge after the edit; re-select edges or reduce displacement.`,
      };
      failedReblends.push({ blend: b, reason: 'edge-lost', diagnostic: diag });
      diagnostics.push(diag);
      continue;
    }

    try {
      const finishOpts = b.kind === 'fillet' && b.continuity === 'G2'
        ? { shape: { kind: 'g2' as const, tension: g2Tension } }
        : {};
      const next = topoNormalizeNames(
        finishBrepEdges(currentBrep, [edgeName], b.sizeMM, b.kind, `${opId}_reblend_${i}`, finishOpts),
      );
      const chk = checkBrep(next, { strict: true });
      if (!chk.valid) {
        throw new Error(chk.issues[0] ?? 'reblended solid failed strict check');
      }
      currentBrep = next;
      reblendedEdgeNames.push(edgeName);
      restoredContinuities.push(b.kind === 'chamfer' ? 'chamfer' : b.continuity);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const diag: KernelDiagnostic = {
        diagnosticCode: 'DIRECT_EDIT_REBLEND_SKIPPED_AFTER_EXTREME_MOVE',
        measured: b.sizeMM,
        unit: 'mm',
        recoveryHint: `Could not re-apply ${b.kind} (${b.sizeMM.toFixed(2)} mm) on edge "${edgeName}" after face edit (${msg}). Reduce displacement or switch to reblendPolicy: 'best-effort'.`,
      };
      failedReblends.push({ blend: b, reason: 'reblend-geometry-failed', diagnostic: diag });
      diagnostics.push(diag);
    }
  }

  if (failedReblends.length > 0 && reblendPolicy === 'strict') {
    const first = failedReblends[0];
    topoDirectFail(
      'GEOMETRY',
      `auto-reblend failed for ${failedReblends.length} blend(s) (first: ${first.blend.kind} "${first.blend.featureId}")`,
      first.diagnostic,
    );
  }

  const finalCheck = checkBrep(currentBrep, { strict: true });
  if (!finalCheck.valid) {
    topoDirectFail('GEOMETRY', `final solid failed strict B-Rep check (${finalCheck.issues[0] ?? 'non-manifold'})`, {
      diagnosticCode: 'DIRECT_EDIT_FACE_TRANSFORM_FAILED',
      recoveryHint: 'Reduce the edit magnitude so the solid stays strictly manifold.',
    });
  }

  const finalBrep = attachOperationLineage(currentBrep, [input], opId, 'topology-direct-edit');
  const volAfter = topoSafeVolume(finalBrep);

  return {
    brep: finalBrep,
    sharpEditedBrep,
    operation: 'topology-direct-edit',
    topologyChanged,
    topologyChangeKind,
    unblendedBlends,
    reblendedEdgeNames,
    restoredContinuities,
    failedReblends,
    diagnostics,
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check: finalCheck,
  };
}

/**
 * Non-destructive live preview for Studio Direct Gizmo drag interactions.
 * Never throws on geometry/reblend failure: returns `valid`, `canCommitStrict`, `previewBrep`,
 * `sharpFallbackBrep`, and structured `KernelDiagnostic`s so the UI can display live feedback
 * when a blend cannot be re-applied after an extreme displacement.
 */
export function previewTopologyDirectFaceEdit(
  input: Brep,
  spec: TopologyDirectFaceSpec,
  options: Omit<TopologyDirectEditOptions, 'reblendPolicy'> = {},
): TopologyDirectPreviewResult {
  try {
    const res = applyTopologyDirectFaceEdit(input, spec, {
      ...options,
      id: options.id ?? 'topology_direct_preview',
      reblendPolicy: 'best-effort',
    });
    return {
      valid: res.check.valid,
      canCommitStrict: res.check.valid && res.failedReblends.length === 0,
      topologyChanged: res.topologyChanged,
      topologyChangeKind: res.topologyChangeKind,
      previewBrep: res.brep,
      sharpFallbackBrep: res.sharpEditedBrep,
      unblendedBlends: res.unblendedBlends,
      reblendedEdgeNames: res.reblendedEdgeNames,
      failedReblends: res.failedReblends,
      diagnostics: res.diagnostics,
      volumeDeltaMM3: res.volumeDeltaMM3,
      check: res.check,
    };
  } catch (err) {
    const diag: KernelDiagnostic = (
      err instanceof Error && 'details' in err && (err as { details?: { diagnostic?: KernelDiagnostic } }).details?.diagnostic
    )
      ? (err as { details: { diagnostic: KernelDiagnostic } }).details.diagnostic
      : {
          diagnosticCode: 'DIRECT_EDIT_PREVIEW_FAILED',
          recoveryHint: err instanceof Error ? err.message : String(err),
        };
    return {
      valid: false,
      canCommitStrict: false,
      topologyChanged: false,
      topologyChangeKind: 'none',
      previewBrep: null,
      sharpFallbackBrep: null,
      unblendedBlends: [],
      reblendedEdgeNames: [],
      failedReblends: [],
      diagnostics: [diag],
      volumeDeltaMM3: 0,
      check: null,
    };
  }
}
