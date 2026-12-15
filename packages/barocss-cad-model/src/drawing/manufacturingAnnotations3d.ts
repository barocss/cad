// 3D TopoKey-anchored manufacturing process callouts (surface roughness Ra, kerf, fit tolerance, thread/draft/weld notes),
// 2D drawing projection reuse, and ISO 10303-242 STEP semantic PMI conversion (#3901).
import {
  curveDomain,
  curveEvaluator,
  faceGeometry,
  type Brep,
  type BrepProjection,
  type StepManufacturingCalloutSpec,
} from '@barocss/cad';
import type {
  ManufacturingCallout,
  ManufacturingDiagnostic,
  ManufacturingSetup,
  ManufacturingSetupMode,
  StudioDoc,
} from '../doc/types';
import { partBreps, type BodyResult } from '../engine/evaluate';
import { add, dot, len, scale, type Vec3 } from '../engine/vec3';
import { toSheet, type ViewPlacement } from './views';
import type { XY } from './types';

export interface ResolvedManufacturingCallout3D {
  readonly id: string;
  readonly setupId: string;
  readonly setupMode: ManufacturingSetupMode;
  readonly callout: ManufacturingCallout;
  /** Canonical formatted engineering text shown in 3D viewer, 2D drawings, and STEP AP242 PMI. */
  readonly text: string;
  readonly resolved: boolean;
  /** Matched body output key (when resolved). */
  readonly bodyKey?: string;
  /** Zero-based index into the evaluated `bodies` array (when resolved). */
  readonly bodyIndex?: number;
  /** Exact matched B-Rep face or edge TopoKey (when resolved). */
  readonly matchedTopoKey?: string;
  /** Exact owning face TopoKey for STEP AP242 ADVANCED_FACE binding (same as matchedTopoKey for face/hole; primary adjacent face for edges). */
  readonly stepTargetFaceKey?: string;
  /** 3D anchor point on the face/edge/hole surface in mm (when resolved). */
  readonly anchorPointMM?: Vec3;
  /** Outward surface normal or leader direction at the anchor point (when resolved). */
  readonly anchorNormal?: Vec3;
  /** 3D leader callout label position in mm (when resolved). */
  readonly leaderPointMM?: Vec3;
}

export interface ResolveManufacturingCalloutsResult {
  readonly setupId: string | null;
  readonly setupMode: ManufacturingSetupMode | null;
  readonly callouts: readonly ResolvedManufacturingCallout3D[];
  readonly resolvedCount: number;
  readonly unresolvedCount: number;
  readonly diagnostics: readonly ManufacturingDiagnostic[];
}

export interface DrawingManufacturingCallout {
  readonly id: string;
  readonly kind: ManufacturingCallout['kind'];
  readonly text: string;
  readonly topoKey: string;
  readonly anchor: XY;
  readonly leader: XY;
  readonly facingView: boolean;
}

function stripSplitSuffix(name: string): string {
  const idx = name.indexOf('#');
  return idx >= 0 ? name.slice(0, idx) : name;
}

function formatNum(v: number): string {
  return Number.isInteger(v) ? String(v) : String(+v.toFixed(4));
}

function formatSigned(v: number): string {
  if (v === 0) return '0';
  return v > 0 ? `+${formatNum(v)}` : formatNum(v);
}

/** Formats a `ManufacturingCallout` into canonical engineering text shared across 3D, 2D drawings, and STEP AP242 PMI. */
export function formatManufacturingCalloutLabel(callout: ManufacturingCallout): string {
  if (callout.label && callout.label.trim()) return callout.label.trim();
  switch (callout.kind) {
    case 'surface-roughness': {
      const parts: string[] = [];
      if (callout.raUm !== undefined && Number.isFinite(callout.raUm)) parts.push(`Ra ${formatNum(callout.raUm)} µm`);
      if (callout.rzUm !== undefined && Number.isFinite(callout.rzUm)) parts.push(`Rz ${formatNum(callout.rzUm)} µm`);
      if (callout.machiningRequired) parts.push('(machined)');
      return parts.length > 0 ? parts.join(' ') : (callout.note?.trim() || 'Ra');
    }
    case 'kerf': {
      const val = callout.kerfMM !== undefined && Number.isFinite(callout.kerfMM)
        ? `Kerf ${formatNum(callout.kerfMM)} mm`
        : 'Kerf';
      return callout.kerfSide ? `${val} (${callout.kerfSide})` : val;
    }
    case 'fit-tolerance': {
      const parts: string[] = [];
      if (callout.nominalMM !== undefined && Number.isFinite(callout.nominalMM)) {
        parts.push(`${callout.anchor.kind === 'hole' ? 'Ø' : ''}${formatNum(callout.nominalMM)}`);
      }
      if (callout.fitClass && callout.fitClass.trim()) parts.push(callout.fitClass.trim());
      if (callout.plusToleranceMM !== undefined || callout.minusToleranceMM !== undefined) {
        const hi = callout.plusToleranceMM !== undefined && Number.isFinite(callout.plusToleranceMM)
          ? formatSigned(callout.plusToleranceMM)
          : '0';
        const lo = callout.minusToleranceMM !== undefined && Number.isFinite(callout.minusToleranceMM)
          ? formatSigned(callout.minusToleranceMM)
          : '0';
        parts.push(`(${hi} / ${lo})`);
      }
      return parts.length > 0 ? parts.join(' ') : (callout.note?.trim() || 'Fit');
    }
    case 'thread-note':
      return callout.threadDesignation?.trim() || callout.note?.trim() || 'Thread';
    case 'draft-note':
      return callout.draftAngleDeg !== undefined && Number.isFinite(callout.draftAngleDeg)
        ? `Draft ${formatNum(callout.draftAngleDeg)}°`
        : (callout.note?.trim() || 'Draft');
    case 'weld-note':
      return callout.note?.trim() || 'Weld';
    case 'process-note':
    default:
      return callout.note?.trim() || 'Process Note';
  }
}

function selectSetup(doc: StudioDoc, setupId?: string): ManufacturingSetup | undefined {
  const setups = doc.manufacturingSetups ?? [];
  if (setupId !== undefined) return setups.find(s => s.id === setupId);
  return setups.find(s => s.active) ?? setups[0];
}

function normalizeEdgeKey(key: string): string {
  const parts = key.split('|').map(p => stripSplitSuffix(p.trim())).filter(Boolean);
  return parts.length === 2 ? parts.sort().join('|') : stripSplitSuffix(key.trim());
}

interface AnchorResolution {
  readonly bodyKey: string;
  readonly bodyIndex: number;
  readonly matchedTopoKey: string;
  readonly stepTargetFaceKey?: string;
  readonly anchorPointMM: Vec3;
  readonly anchorNormal: Vec3;
}

function safePartBreps(doc: StudioDoc): ReadonlyMap<string, Brep> {
  const map = new Map<string, Brep>();
  try {
    for (const entry of partBreps(doc)) map.set(entry.key, entry.brep);
  } catch { /* empty or unevaluable doc: fall back to mesh faces */ }
  return map;
}

function resolveFaceOrHoleAnchor(
  bodies: readonly BodyResult[],
  brepByKey: ReadonlyMap<string, Brep>,
  topoKey: string,
  bodyKeyFilter?: string,
): AnchorResolution | null {
  const target = topoKey.trim();
  const targetBase = stripSplitSuffix(target);

  for (let bi = 0; bi < bodies.length; bi++) {
    const body = bodies[bi];
    if (bodyKeyFilter && body.key !== bodyKeyFilter) continue;

    // 1. Prefer exact B-Rep face match (exact analytic geometry + DisplayMesh centroid fallback)
    const brep = brepByKey.get(body.key);
    if (brep) {
      const matchedFace =
        brep.faces.find(f => (f.name ?? f.id) === target || f.id === target) ??
        brep.faces.find(f => stripSplitSuffix(f.name ?? f.id) === targetBase);
      if (matchedFace) {
        const meshFace =
          body.mesh.faces.find(mf => mf.name === (matchedFace.name ?? matchedFace.id)) ??
          body.mesh.faces.find(mf => stripSplitSuffix(mf.name) === targetBase);
        const geom = faceGeometry(matchedFace);
        let anchorPointMM: Vec3;
        let anchorNormal: Vec3;
        if (meshFace) {
          anchorPointMM = [meshFace.centroid[0], meshFace.centroid[1], meshFace.centroid[2]];
          anchorNormal = geom.kind === 'plane'
            ? [geom.n[0], geom.n[1], geom.n[2]]
            : [meshFace.normal[0], meshFace.normal[1], meshFace.normal[2]];
        } else if (geom.kind === 'plane') {
          anchorPointMM = [geom.o[0], geom.o[1], geom.o[2]];
          anchorNormal = [geom.n[0], geom.n[1], geom.n[2]];
        } else if (geom.kind === 'cylinder') {
          anchorPointMM = [geom.c[0], geom.c[1], geom.c[2]];
          anchorNormal = [geom.a[0], geom.a[1], geom.a[2]];
        } else {
          anchorPointMM = [0, 0, 0];
          anchorNormal = [0, 0, 1];
        }
        const nLen = len(anchorNormal);
        const unitN: Vec3 = nLen > 1e-12 ? scale(anchorNormal, 1 / nLen) : [0, 0, 1];
        const resolvedName = matchedFace.name ?? matchedFace.id;
        return {
          bodyKey: body.key,
          bodyIndex: bi,
          matchedTopoKey: resolvedName,
          stepTargetFaceKey: resolvedName,
          anchorPointMM,
          anchorNormal: unitN,
        };
      }
    }

    // 2. Fallback to DisplayMesh face table if body has no B-Rep
    const meshFace =
      body.mesh.faces.find(mf => mf.name === target) ??
      body.mesh.faces.find(mf => stripSplitSuffix(mf.name) === targetBase);
    if (meshFace) {
      const nLen = len(meshFace.normal);
      const unitN: Vec3 = nLen > 1e-12 ? scale(meshFace.normal, 1 / nLen) : [0, 0, 1];
      return {
        bodyKey: body.key,
        bodyIndex: bi,
        matchedTopoKey: meshFace.name,
        stepTargetFaceKey: meshFace.name,
        anchorPointMM: [meshFace.centroid[0], meshFace.centroid[1], meshFace.centroid[2]],
        anchorNormal: unitN,
      };
    }
  }

  return null;
}

function edgeAdjacentFaces(brep: Brep, edgeId: string): readonly string[] {
  const loopToFace = new Map<string, string>();
  for (const lp of brep.loops) loopToFace.set(lp.id, lp.face);
  const faces: string[] = [];
  for (const ce of brep.coedges) {
    if (ce.edge !== edgeId) continue;
    const fid = loopToFace.get(ce.loop);
    if (fid && !faces.includes(fid)) faces.push(fid);
  }
  return faces;
}

function resolveEdgeAnchor(
  bodies: readonly BodyResult[],
  brepByKey: ReadonlyMap<string, Brep>,
  topoKey: string,
  bodyKeyFilter?: string,
): AnchorResolution | null {
  const target = topoKey.trim();
  const targetNorm = normalizeEdgeKey(target);

  for (let bi = 0; bi < bodies.length; bi++) {
    const body = bodies[bi];
    if (bodyKeyFilter && body.key !== bodyKeyFilter) continue;
    const brep = brepByKey.get(body.key);
    if (!brep) continue;

    const faceById = new Map(brep.faces.map(f => [f.id, f]));
    const vertexById = new Map(brep.vertices.map(v => [v.id, v]));

    // Match by explicit edge.name / edge.id OR by canonical `faceA|faceB` adjacency pair
    for (const edge of brep.edges) {
      const adjIds = edgeAdjacentFaces(brep, edge.id);
      const adjNames = adjIds.map(fid => faceById.get(fid)?.name ?? fid);
      const pairKey = adjNames.length >= 2 ? normalizeEdgeKey(`${adjNames[0]}|${adjNames[1]}`) : '';
      const edgeName = edge.name ?? (adjNames.length >= 2 ? `${stripSplitSuffix(adjNames[0])}|${stripSplitSuffix(adjNames[1])}` : edge.id);

      const matched =
        edge.id === target ||
        edge.name === target ||
        (edge.name !== undefined && normalizeEdgeKey(edge.name) === targetNorm) ||
        (pairKey.length > 0 && pairKey === targetNorm);
      if (!matched) continue;

      // Exact analytic midpoint on the edge curve (exact for circles, arcs, NURBS, and lines!)
      let midpoint: Vec3;
      try {
        const [t0, t1] = curveDomain(edge.curve);
        const evalFn = curveEvaluator(edge.curve);
        const p = evalFn(0.5 * (t0 + t1));
        midpoint = [p[0], p[1], p[2]];
      } catch {
        const v0 = vertexById.get(edge.vertices[0])?.point ?? [0, 0, 0];
        const v1 = vertexById.get(edge.vertices[1])?.point ?? [0, 0, 0];
        midpoint = [0.5 * (v0[0] + v1[0]), 0.5 * (v0[1] + v1[1]), 0.5 * (v0[2] + v1[2])];
      }

      // Average outward normals of adjacent faces for clean 3D leader extrusion
      let nx = 0;
      let ny = 0;
      let nz = 0;
      for (const fid of adjIds) {
        const f = faceById.get(fid);
        if (!f) continue;
        const g = faceGeometry(f);
        if (g.kind === 'plane') {
          nx += g.n[0];
          ny += g.n[1];
          nz += g.n[2];
        }
      }
      const nLen = Math.hypot(nx, ny, nz);
      const anchorNormal: Vec3 = nLen > 1e-12 ? [nx / nLen, ny / nLen, nz / nLen] : [0, 0, 1];

      // Prefer the first face named in an explicit `faceA|faceB` key for deterministic STEP AP242 face binding.
      const preferredFacePrefix = target.includes('|') ? stripSplitSuffix(target.split('|')[0].trim()) : '';
      const primaryFaceName =
        (preferredFacePrefix ? adjNames.find(n => stripSplitSuffix(n) === preferredFacePrefix) : undefined) ??
        adjNames[0];

      return {
        bodyKey: body.key,
        bodyIndex: bi,
        matchedTopoKey: edgeName,
        ...(primaryFaceName ? { stepTargetFaceKey: primaryFaceName } : {}),
        anchorPointMM: midpoint,
        anchorNormal,
      };
    }
  }

  return null;
}

/**
 * Resolves all 3D TopoKey-anchored manufacturing callouts of the active (or specified) `ManufacturingSetup`
 * against the latest evaluated `BodyResult`s. Never crashes on missing TopoKeys — emits structured diagnostics.
 */
export function resolveManufacturingCallouts(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: {
    readonly setupId?: string;
    readonly defaultLeaderLengthMM?: number;
    readonly breps?: readonly { readonly key: string; readonly brep: Brep }[];
  } = {},
): ResolveManufacturingCalloutsResult {
  const setup = selectSetup(doc, options.setupId);
  if (!setup) {
    return {
      setupId: null,
      setupMode: null,
      callouts: [],
      resolvedCount: 0,
      unresolvedCount: 0,
      diagnostics: options.setupId
        ? [{
            severity: 'warning',
            code: 'NO_ACTIVE_SETUP',
            setupId: options.setupId,
            message: `Manufacturing setup "${options.setupId}" was not found in document.`,
          }]
        : [],
    };
  }

  const brepByKey = options.breps
    ? new Map(options.breps.map(b => [b.key, b.brep]))
    : safePartBreps(doc);
  const leaderLen = options.defaultLeaderLengthMM ?? 10;
  const diagnostics: ManufacturingDiagnostic[] = [];
  const callouts: ResolvedManufacturingCallout3D[] = [];
  let resolvedCount = 0;
  let unresolvedCount = 0;

  const isVec3 = (v: unknown): v is Vec3 =>
    Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x));

  for (const callout of setup.callouts ?? []) {
    if (!callout || typeof callout !== 'object' || !callout.anchor || typeof callout.anchor !== 'object') continue;
    const text = formatManufacturingCalloutLabel(callout);
    const anchor = callout.anchor;
    const topoKeyValid = typeof anchor.topoKey === 'string' && anchor.topoKey.trim().length > 0;
    const hit = !topoKeyValid
      ? null
      : anchor.kind === 'edge'
        ? resolveEdgeAnchor(bodies, brepByKey, anchor.topoKey, anchor.bodyKey)
        : resolveFaceOrHoleAnchor(bodies, brepByKey, anchor.topoKey, anchor.bodyKey);

    if (!hit) {
      unresolvedCount++;
      diagnostics.push({
        severity: 'warning',
        code: 'UNRESOLVED_TOPO_KEY',
        setupId: setup.id,
        targetId: callout.id,
        topoKey: anchor.topoKey,
        message: `Manufacturing callout "${callout.id}" (${callout.kind}) references missing ${anchor.kind} TopoKey "${anchor.topoKey}".`,
      });
      callouts.push({
        id: callout.id,
        setupId: setup.id,
        setupMode: setup.mode,
        callout,
        text,
        resolved: false,
      });
      continue;
    }

    resolvedCount++;
    const offset: Vec3 = isVec3(anchor.offsetMM)
      ? [anchor.offsetMM[0], anchor.offsetMM[1], anchor.offsetMM[2]]
      : scale(hit.anchorNormal, leaderLen);
    const leaderPointMM = add(hit.anchorPointMM, offset);

    callouts.push({
      id: callout.id,
      setupId: setup.id,
      setupMode: setup.mode,
      callout,
      text,
      resolved: true,
      bodyKey: hit.bodyKey,
      bodyIndex: hit.bodyIndex,
      matchedTopoKey: hit.matchedTopoKey,
      ...(hit.stepTargetFaceKey ? { stepTargetFaceKey: hit.stepTargetFaceKey } : {}),
      anchorPointMM: hit.anchorPointMM,
      anchorNormal: hit.anchorNormal,
      leaderPointMM,
    });
  }

  return {
    setupId: setup.id,
    setupMode: setup.mode,
    callouts,
    resolvedCount,
    unresolvedCount,
    diagnostics,
  };
}

/**
 * Projects resolved 3D manufacturing callouts onto a 2D drawing view (`ViewPlacement` + `BrepProjection`)
 * so 3D Ra/kerf/fit/thread/draft callouts are reused directly on 2D engineering sheets without duplication.
 */
export function projectManufacturingCalloutsTo2D(
  resolvedCallouts: readonly ResolvedManufacturingCallout3D[],
  v: ViewPlacement,
  pr: BrepProjection,
): DrawingManufacturingCallout[] {
  const out: DrawingManufacturingCallout[] = [];
  for (const rc of resolvedCallouts) {
    if (!rc.resolved || !rc.anchorPointMM || !rc.leaderPointMM || !rc.anchorNormal) continue;
    const anchor2d: XY = [dot(rc.anchorPointMM, pr.right), dot(rc.anchorPointMM, pr.up)];
    const leader2d: XY = [dot(rc.leaderPointMM, pr.right), dot(rc.leaderPointMM, pr.up)];
    const facingView = dot(rc.anchorNormal, pr.toward) >= -1e-6;
    out.push({
      id: rc.id,
      kind: rc.callout.kind,
      text: rc.text,
      topoKey: rc.matchedTopoKey ?? rc.callout.anchor.topoKey,
      anchor: toSheet(v, anchor2d),
      leader: toSheet(v, leader2d),
      facingView,
    });
  }
  return out;
}

/**
 * Converts resolved 3D manufacturing callouts into ISO 10303-242 `StepManufacturingCalloutSpec` entries
 * bound to exact `ADVANCED_FACE` entities for `exportStep(..., { semanticPmi: { manufacturingCallouts } })`.
 */
export function manufacturingCalloutsToStepPmi(
  resolvedCallouts: readonly ResolvedManufacturingCallout3D[],
  options: { readonly brepIndex?: number } = {},
): StepManufacturingCalloutSpec[] {
  const out: StepManufacturingCalloutSpec[] = [];
  for (const rc of resolvedCallouts) {
    if (!rc.resolved || !rc.stepTargetFaceKey) continue;
    const c = rc.callout;
    out.push({
      id: `${rc.setupId}:${rc.id}`,
      kind: c.kind,
      label: rc.text,
      setupMode: rc.setupMode,
      ...(c.note ? { note: c.note } : {}),
      ...(c.raUm !== undefined && Number.isFinite(c.raUm) && c.raUm > 0 ? { raUm: c.raUm } : {}),
      ...(c.rzUm !== undefined && Number.isFinite(c.rzUm) && c.rzUm > 0 ? { rzUm: c.rzUm } : {}),
      ...(c.machiningRequired !== undefined ? { machiningRequired: c.machiningRequired } : {}),
      ...(c.kerfMM !== undefined && Number.isFinite(c.kerfMM) && c.kerfMM >= 0 ? { kerfMM: c.kerfMM } : {}),
      ...(c.kerfSide ? { kerfSide: c.kerfSide } : {}),
      ...(c.fitClass ? { fitClass: c.fitClass } : {}),
      ...(c.nominalMM !== undefined && Number.isFinite(c.nominalMM) && c.nominalMM > 0 ? { nominalMM: c.nominalMM } : {}),
      ...(c.plusToleranceMM !== undefined && Number.isFinite(c.plusToleranceMM) ? { plusToleranceMM: c.plusToleranceMM } : {}),
      ...(c.minusToleranceMM !== undefined && Number.isFinite(c.minusToleranceMM) ? { minusToleranceMM: c.minusToleranceMM } : {}),
      ...(c.threadDesignation ? { threadDesignation: c.threadDesignation } : {}),
      ...(c.draftAngleDeg !== undefined && Number.isFinite(c.draftAngleDeg) && c.draftAngleDeg > 0 ? { draftAngleDeg: c.draftAngleDeg } : {}),
      targetFaceId: rc.stepTargetFaceKey,
      ...(options.brepIndex !== undefined ? { brepIndex: options.brepIndex } : rc.bodyIndex !== undefined ? { brepIndex: rc.bodyIndex } : {}),
    });
  }
  return out;
}
