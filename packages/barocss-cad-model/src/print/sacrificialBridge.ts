// Export-only FDM 1-layer sacrificial print bridges for overhanging counterbore & stepped through-holes (#3901).
// Never mutates the source B-Rep: bridges are detected analytically from exact B-Rep plane/cylinder topology,
// managed with persistent 3-state (auto / on / off) overrides, previewed as translucent overlays, and synthesized
// strictly into export-only 3MF/STL copies with exact `layerHeightMM` thickness.
import { faceGeometry, type Brep, type BrepFace, type FaceGeometry } from '@barocss/cad';
import type {
  ManufacturingDiagnostic,
  ManufacturingSetupMode,
  SacrificialBridgeOverride,
  SacrificialBridgeState,
} from '../doc/manufacturingSetupTypes';
import { add, cross, dot, len, scale, sub, type Vec3 } from '../engine/vec3';

export interface SacrificialBridgeCandidate {
  /** Stable persistent TopoKey identifying this hole (bore cylinder base name). */
  readonly holeKey: string;
  /** Persistent TopoKey of the overhanging planar step/ceiling face. */
  readonly stepFaceKey: string;
  /** Persistent TopoKey of the inner cylindrical through-bore face. */
  readonly boreFaceKey: string;
  /** Zero-based index into the input `breps` array. */
  readonly bodyIndex: number;
  readonly kind: 'counterbore-step' | 'pocket-through-hole' | 'forced-bore';
  /** Effective 3-state policy (`'auto' | 'on' | 'off'`). */
  readonly state: SacrificialBridgeState;
  /** True when this bridge will be synthesized into export-only 3MF/STL meshes. */
  readonly active: boolean;
  /** 3D center point of the bottom of the sacrificial membrane on the cylinder axis (mm). */
  readonly center: Vec3;
  /** Unit build direction vector along which the membrane extrudes by `thicknessMM`. */
  readonly axis: Vec3;
  /** Inner bore radius in mm. */
  readonly boreRadiusMM: number;
  /** Effective membrane radius in mm (`boreRadiusMM + radialOverlapMM`). */
  readonly membraneRadiusMM: number;
  /** Coaxial outer counterbore radius in mm when the step has a circular outer wall. */
  readonly outerRadiusMM?: number;
  /** Axial elevation of the overhanging step plane along `axis` (mm). */
  readonly stepElevationMM: number;
  /** Axial extent of the inner bore above `stepElevationMM` (mm). */
  readonly boreExtentAboveMM: number;
  /** Exact 1-layer sacrificial membrane thickness in mm (`layerHeightMM` or override). */
  readonly thicknessMM: number;
}

export interface DetectSacrificialBridgesOptions {
  /** FDM layer height in mm (must be finite > 0; e.g. `0.2`). */
  readonly layerHeightMM: number;
  /** Print build-up direction in part coordinates (default `[0, 0, 1]`). */
  readonly buildDirection?: readonly [number, number, number];
  /** Default auto-detection policy (`'auto'` default, or `'off'`). */
  readonly defaultPolicy?: 'auto' | 'off';
  /** Persistent per-hole 3-state overrides (`auto` / `on` / `off`). */
  readonly overrides?: readonly SacrificialBridgeOverride[];
  /** Optional owning setup ID for structured diagnostics. */
  readonly setupId?: string;
  /** Optional process mode guard; non-FDM modes emit a diagnostic and synthesize 0 bridges. */
  readonly mode?: ManufacturingSetupMode;
}

export interface SacrificialBridgeDetectionResult {
  readonly bridges: readonly SacrificialBridgeCandidate[];
  readonly activeBridges: readonly SacrificialBridgeCandidate[];
  readonly buildDirection: Vec3;
  readonly layerHeightMM: number | null;
  readonly diagnostics: readonly ManufacturingDiagnostic[];
}

export interface SacrificialBridgeMesh {
  readonly holeKey: string;
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly thicknessMM: number;
  readonly radiusMM: number;
  readonly minElevationMM: number;
  readonly maxElevationMM: number;
  readonly signedVolumeMM3: number;
}

export interface SacrificialBridgePreviewOverlay {
  readonly holeKey: string;
  readonly stepFaceKey: string;
  readonly boreFaceKey: string;
  readonly state: SacrificialBridgeState;
  readonly active: boolean;
  readonly center: Vec3;
  readonly axis: Vec3;
  readonly radiusMM: number;
  readonly thicknessMM: number;
  /** Translucent viewport preview color (`#F59E0B` active, `#94A3B8` suppressed). */
  readonly color: string;
  /** Translucent viewport preview opacity (`0.42` active, `0.16` suppressed). */
  readonly opacity: number;
  readonly mesh: SacrificialBridgeMesh;
}

export interface SynthesizedBridgeMeshResult {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly baseTriangleCount: number;
  readonly addedTriangleCount: number;
  readonly bridgeCount: number;
  readonly bridges: readonly SacrificialBridgeMesh[];
}

const DEFAULT_UP: Vec3 = [0, 0, 1];

function stripSplitSuffix(name: string): string {
  const idx = name.indexOf('#');
  return idx >= 0 ? name.slice(0, idx) : name;
}

function normalizeUnit(v: readonly number[]): Vec3 | null {
  if (v.length !== 3 || !v.every(x => typeof x === 'number' && Number.isFinite(x))) return null;
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!(l > 1e-12)) return null;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function orthonormalBasis(axis: Vec3): { readonly u: Vec3; readonly v: Vec3; readonly w: Vec3 } {
  const w = axis;
  const ref: Vec3 = Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const rawU = cross(ref, w);
  const uLen = len(rawU);
  const u: Vec3 = uLen > 1e-12 ? scale(rawU, 1 / uLen) : [1, 0, 0];
  const v = cross(w, u);
  return { u, v, w };
}

function radialDistancePointToLine(p: Vec3, linePoint: Vec3, lineDir: Vec3): number {
  const d = sub(p, linePoint);
  const axial = dot(d, lineDir);
  const perp = sub(d, scale(lineDir, axial));
  return len(perp);
}

interface RawBridgeCandidate {
  readonly holeKey: string;
  readonly stepFaceKey: string;
  readonly boreFaceKey: string;
  readonly rawStepNames: readonly string[];
  readonly rawBoreNames: readonly string[];
  readonly bodyIndex: number;
  readonly kind: 'counterbore-step' | 'pocket-through-hole' | 'forced-bore';
  readonly center: Vec3;
  readonly boreRadiusMM: number;
  readonly outerRadiusMM?: number;
  readonly stepElevationMM: number;
  readonly boreExtentAboveMM: number;
}

interface BrepTopologyIndex {
  readonly brep: Brep;
  readonly bodyIndex: number;
  readonly bedZ: number;
  readonly faceById: ReadonlyMap<string, BrepFace>;
  readonly loopById: ReadonlyMap<string, Brep['loops'][number]>;
  readonly coedgeById: ReadonlyMap<string, Brep['coedges'][number]>;
  readonly edgeById: ReadonlyMap<string, Brep['edges'][number]>;
  readonly vertexById: ReadonlyMap<string, Brep['vertices'][number]>;
  readonly geomByFaceId: ReadonlyMap<string, FaceGeometry>;
  readonly axialSpanByFaceId: ReadonlyMap<string, readonly [number, number]>;
}

function indexBrepTopology(brep: Brep, bodyIndex: number, buildDir: Vec3): BrepTopologyIndex {
  const faceById = new Map<string, BrepFace>();
  const loopById = new Map<string, Brep['loops'][number]>();
  const coedgeById = new Map<string, Brep['coedges'][number]>();
  const edgeById = new Map<string, Brep['edges'][number]>();
  const vertexById = new Map<string, Brep['vertices'][number]>();
  const geomByFaceId = new Map<string, FaceGeometry>();
  const axialSpanByFaceId = new Map<string, readonly [number, number]>();

  let bedZ = Infinity;
  for (const v of brep.vertices) {
    vertexById.set(v.id, v);
    const z = dot(v.point, buildDir);
    if (z < bedZ) bedZ = z;
  }
  for (const e of brep.edges) edgeById.set(e.id, e);
  for (const ce of brep.coedges) coedgeById.set(ce.id, ce);
  for (const lp of brep.loops) loopById.set(lp.id, lp);

  for (const f of brep.faces) {
    faceById.set(f.id, f);
    geomByFaceId.set(f.id, faceGeometry(f));
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const lid of f.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coedgeById.get(cid);
        if (!ce) continue;
        const edge = edgeById.get(ce.edge);
        if (!edge) continue;
        for (const vid of edge.vertices) {
          const v = vertexById.get(vid);
          if (!v) continue;
          const z = dot(v.point, buildDir);
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
      }
    }
    axialSpanByFaceId.set(f.id, [minZ, maxZ]);
  }

  return { brep, bodyIndex, bedZ, faceById, loopById, coedgeById, edgeById, vertexById, geomByFaceId, axialSpanByFaceId };
}

/** Finds all overhanging stepped/counterbore through-holes on a single indexed B-Rep. */
function detectRawOverhangHoleBridges(idx: BrepTopologyIndex, buildDir: Vec3): RawBridgeCandidate[] {
  const found: RawBridgeCandidate[] = [];
  const seenKeys = new Set<string>();

  for (const pf of idx.brep.faces) {
    const pGeom = idx.geomByFaceId.get(pf.id);
    if (!pGeom || pGeom.kind !== 'plane') continue;

    // Must be an overhanging horizontal ceiling facing DOWN (-buildDir), strictly above the print bed.
    const nb = dot(pGeom.n, buildDir);
    if (nb > -1 + 1e-4) continue;
    const zStep = dot(pGeom.o, buildDir);
    if (!(zStep > idx.bedZ + 1e-3)) continue;

    // Collect outer-loop adjacent coaxial outer cylinder if present (distinguishes counterbore vs rectangular pocket).
    const outerCylinders: { readonly c: Vec3; readonly r: number; readonly minZ: number }[] = [];
    for (const lid of pf.loops) {
      const lp = idx.loopById.get(lid);
      if (!lp || lp.kind !== 'outer') continue;
      for (const cid of lp.coedges) {
        const ce = idx.coedgeById.get(cid);
        if (!ce?.twin) continue;
        const twin = idx.coedgeById.get(ce.twin);
        const adjLoop = twin ? idx.loopById.get(twin.loop) : undefined;
        const adjFace = adjLoop ? idx.faceById.get(adjLoop.face) : undefined;
        const adjGeom = adjFace ? idx.geomByFaceId.get(adjFace.id) : undefined;
        if (!adjFace || !adjGeom || adjGeom.kind !== 'cylinder' || adjGeom.out !== -1) continue;
        if (Math.abs(dot(adjGeom.a, buildDir)) < 1 - 1e-4) continue;
        const span = idx.axialSpanByFaceId.get(adjFace.id);
        if (!span) continue;
        outerCylinders.push({ c: adjGeom.c, r: adjGeom.r, minZ: span[0] });
      }
    }

    // Inspect each inner loop of the overhanging ceiling face for an upward-extending circular bore.
    for (const lid of pf.loops) {
      const lp = idx.loopById.get(lid);
      if (!lp || lp.kind !== 'inner' || lp.coedges.length === 0) continue;

      let boreAxisPoint: Vec3 | null = null;
      let boreRadius = -1;
      let boreMaxZ = -Infinity;
      let allCoaxialCyl = true;
      const boreFaces: BrepFace[] = [];

      for (const cid of lp.coedges) {
        const ce = idx.coedgeById.get(cid);
        if (!ce?.twin) {
          allCoaxialCyl = false;
          break;
        }
        const twin = idx.coedgeById.get(ce.twin);
        const adjLoop = twin ? idx.loopById.get(twin.loop) : undefined;
        const adjFace = adjLoop ? idx.faceById.get(adjLoop.face) : undefined;
        const adjGeom = adjFace ? idx.geomByFaceId.get(adjFace.id) : undefined;
        if (!adjFace || !adjGeom || adjGeom.kind !== 'cylinder' || adjGeom.out !== -1) {
          allCoaxialCyl = false;
          break;
        }
        if (Math.abs(dot(adjGeom.a, buildDir)) < 1 - 1e-4) {
          allCoaxialCyl = false;
          break;
        }
        if (boreAxisPoint === null) {
          boreAxisPoint = adjGeom.c;
          boreRadius = adjGeom.r;
        } else {
          if (
            Math.abs(adjGeom.r - boreRadius) > 1e-3 ||
            radialDistancePointToLine(adjGeom.c, boreAxisPoint, buildDir) > 1e-3
          ) {
            allCoaxialCyl = false;
            break;
          }
        }
        const span = idx.axialSpanByFaceId.get(adjFace.id);
        if (span && span[1] > boreMaxZ) boreMaxZ = span[1];
        boreFaces.push(adjFace);
      }

      if (!allCoaxialCyl || boreAxisPoint === null || !(boreRadius > 1e-6)) continue;
      const boreExtentAboveMM = boreMaxZ - zStep;
      if (!(boreExtentAboveMM > 1e-4)) continue;

      // Exact center on the cylinder axis at the overhanging step plane elevation.
      const center = add(boreAxisPoint, scale(buildDir, zStep - dot(boreAxisPoint, buildDir)));

      // Check if an outer coaxial counterbore wall exists below the step.
      const matchedOuter = outerCylinders.find(
        oc => oc.r > boreRadius + 1e-4 && oc.minZ < zStep - 1e-4 && radialDistancePointToLine(oc.c, boreAxisPoint!, buildDir) <= 1e-3,
      );

      const stepRaw = pf.name ?? pf.id;
      const stepFaceKey = stripSplitSuffix(stepRaw);
      const boreRawNames = boreFaces.map(bf => bf.name ?? bf.id);
      const boreFaceKey = stripSplitSuffix(boreRawNames[0]);
      const dedupeKey = `${idx.bodyIndex}|${boreFaceKey}|${Math.round(center[0] * 1000)},${Math.round(center[1] * 1000)},${Math.round(zStep * 1000)}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const sameKeyCount = found.filter(c => c.boreFaceKey === boreFaceKey).length;
      const holeKey = sameKeyCount === 0
        ? boreFaceKey
        : `${boreFaceKey}@${Math.round(center[0] * 100) / 100},${Math.round(center[1] * 100) / 100}`;

      found.push({
        holeKey,
        stepFaceKey,
        boreFaceKey,
        rawStepNames: [stepRaw],
        rawBoreNames: boreRawNames,
        bodyIndex: idx.bodyIndex,
        kind: matchedOuter ? 'counterbore-step' : 'pocket-through-hole',
        center,
        boreRadiusMM: boreRadius,
        ...(matchedOuter ? { outerRadiusMM: matchedOuter.r } : {}),
        stepElevationMM: zStep,
        boreExtentAboveMM,
      });
    }
  }

  return found;
}

function overrideMatchesCandidate(overrideKey: string, cand: RawBridgeCandidate): boolean {
  const norm = stripSplitSuffix(overrideKey.trim());
  if (!norm) return false;
  if (cand.holeKey === norm || cand.boreFaceKey === norm || cand.stepFaceKey === norm) return true;
  if (cand.rawBoreNames.some(n => n === overrideKey || stripSplitSuffix(n) === norm)) return true;
  if (cand.rawStepNames.some(n => n === overrideKey || stripSplitSuffix(n) === norm)) return true;
  return false;
}

function findForcedBoreByTopoKey(
  indices: readonly BrepTopologyIndex[],
  holeKey: string,
  buildDir: Vec3,
): RawBridgeCandidate | null {
  const target = holeKey.trim();
  const targetBase = stripSplitSuffix(target);
  for (const idx of indices) {
    // 1. Direct match on an internal bore cylindrical face parallel to buildDir
    const matchingCyls = idx.brep.faces.filter(f => {
      const name = f.name ?? f.id;
      if (name !== target && stripSplitSuffix(name) !== targetBase) return false;
      const g = idx.geomByFaceId.get(f.id);
      return Boolean(g && g.kind === 'cylinder' && g.out === -1 && Math.abs(dot(g.a, buildDir)) > 1 - 1e-4);
    });
    if (matchingCyls.length > 0) {
      const g0 = idx.geomByFaceId.get(matchingCyls[0].id) as Extract<FaceGeometry, { kind: 'cylinder' }>;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const cf of matchingCyls) {
        const span = idx.axialSpanByFaceId.get(cf.id);
        if (!span) continue;
        if (span[0] < minZ) minZ = span[0];
        if (span[1] > maxZ) maxZ = span[1];
      }
      if (Number.isFinite(minZ) && maxZ > minZ + 1e-4) {
        const center = add(g0.c, scale(buildDir, minZ - dot(g0.c, buildDir)));
        return {
          holeKey: targetBase,
          stepFaceKey: targetBase,
          boreFaceKey: targetBase,
          rawStepNames: [target],
          rawBoreNames: matchingCyls.map(f => f.name ?? f.id),
          bodyIndex: idx.bodyIndex,
          kind: 'forced-bore',
          center,
          boreRadiusMM: g0.r,
          stepElevationMM: minZ,
          boreExtentAboveMM: maxZ - minZ,
        };
      }
    }

    // 2. Match on a planar step face (even if facing upward) with an inner circular bore loop
    const matchingPlanes = idx.brep.faces.filter(f => {
      const name = f.name ?? f.id;
      if (name !== target && stripSplitSuffix(name) !== targetBase) return false;
      const g = idx.geomByFaceId.get(f.id);
      return Boolean(g && g.kind === 'plane' && Math.abs(dot(g.n, buildDir)) > 1 - 1e-4);
    });
    for (const pf of matchingPlanes) {
      const pg = idx.geomByFaceId.get(pf.id) as Extract<FaceGeometry, { kind: 'plane' }>;
      const zStep = dot(pg.o, buildDir);
      for (const lid of pf.loops) {
        const lp = idx.loopById.get(lid);
        if (!lp || lp.kind !== 'inner') continue;
        for (const cid of lp.coedges) {
          const ce = idx.coedgeById.get(cid);
          const twin = ce?.twin ? idx.coedgeById.get(ce.twin) : undefined;
          const adjLoop = twin ? idx.loopById.get(twin.loop) : undefined;
          const adjFace = adjLoop ? idx.faceById.get(adjLoop.face) : undefined;
          const adjGeom = adjFace ? idx.geomByFaceId.get(adjFace.id) : undefined;
          if (!adjFace || !adjGeom || adjGeom.kind !== 'cylinder' || adjGeom.out !== -1) continue;
          if (Math.abs(dot(adjGeom.a, buildDir)) < 1 - 1e-4) continue;
          const span = idx.axialSpanByFaceId.get(adjFace.id);
          if (!span || !(span[1] > span[0] + 1e-4)) continue;
          const extendsAbove = span[1] > zStep + 1e-4;
          const anchorZ = extendsAbove ? zStep : span[0];
          const boreExtentAboveMM = extendsAbove ? span[1] - zStep : span[1] - span[0];
          if (!(boreExtentAboveMM > 1e-4)) continue;
          const center = add(adjGeom.c, scale(buildDir, anchorZ - dot(adjGeom.c, buildDir)));
          const boreBase = stripSplitSuffix(adjFace.name ?? adjFace.id);
          return {
            holeKey: boreBase,
            stepFaceKey: targetBase,
            boreFaceKey: boreBase,
            rawStepNames: [pf.name ?? pf.id],
            rawBoreNames: [adjFace.name ?? adjFace.id],
            bodyIndex: idx.bodyIndex,
            kind: 'forced-bore',
            center,
            boreRadiusMM: adjGeom.r,
            stepElevationMM: anchorZ,
            boreExtentAboveMM,
          };
        }
      }
    }
  }
  return null;
}

/**
 * Analytically detects overhanging counterbore & stepped through-holes that require 1-layer FDM sacrificial print
 * bridges, applies persistent 3-state (`auto` / `on` / `off`) overrides, and returns non-throwing diagnostics.
 */
export function detectSacrificialBridges(
  inputBreps: Brep | readonly Brep[],
  options: DetectSacrificialBridgesOptions,
): SacrificialBridgeDetectionResult {
  const breps: readonly Brep[] = Array.isArray(inputBreps) ? inputBreps : [inputBreps as Brep];
  const diagnostics: ManufacturingDiagnostic[] = [];
  const setupId = options.setupId;

  let buildDir = DEFAULT_UP;
  if (options.buildDirection !== undefined) {
    const parsed = normalizeUnit(options.buildDirection);
    if (!parsed) {
      diagnostics.push({
        severity: 'warning',
        code: 'INVALID_BUILD_DIRECTION',
        ...(setupId ? { setupId } : {}),
        message: `Invalid buildDirection ${JSON.stringify(options.buildDirection)}; falling back to [0, 0, 1].`,
      });
    } else {
      buildDir = parsed;
    }
  }

  if (options.mode !== undefined && options.mode !== 'fdm') {
    diagnostics.push({
      severity: 'info',
      code: 'BRIDGE_NON_FDM_MODE',
      ...(setupId ? { setupId } : {}),
      message: `Sacrificial print bridges apply only to "fdm" setups (current mode is "${options.mode}").`,
    });
    return {
      bridges: [],
      activeBridges: [],
      buildDirection: buildDir,
      layerHeightMM: Number.isFinite(options.layerHeightMM) && options.layerHeightMM > 0 ? options.layerHeightMM : null,
      diagnostics,
    };
  }

  if (typeof options.layerHeightMM !== 'number' || !Number.isFinite(options.layerHeightMM) || options.layerHeightMM <= 0) {
    diagnostics.push({
      severity: 'warning',
      code: 'INVALID_LAYER_HEIGHT',
      ...(setupId ? { setupId } : {}),
      message: `Sacrificial bridge synthesis skipped: layerHeightMM must be a finite positive number (got ${String(options.layerHeightMM)}).`,
    });
    return {
      bridges: [],
      activeBridges: [],
      buildDirection: buildDir,
      layerHeightMM: null,
      diagnostics,
    };
  }

  const defaultPolicy = options.defaultPolicy ?? 'auto';
  const overrides = options.overrides ?? [];
  const indices = breps.map((b, i) => indexBrepTopology(b, i, buildDir));

  const rawCandidates: RawBridgeCandidate[] = [];
  for (const idx of indices) {
    rawCandidates.push(...detectRawOverhangHoleBridges(idx, buildDir));
  }

  const matchedOverrides = new Set<number>();
  const resolved: SacrificialBridgeCandidate[] = [];

  for (const cand of rawCandidates) {
    let matchedOv: SacrificialBridgeOverride | undefined;
    for (let oi = 0; oi < overrides.length; oi++) {
      if (overrideMatchesCandidate(overrides[oi].holeKey, cand)) {
        matchedOv = overrides[oi];
        matchedOverrides.add(oi);
      }
    }

    const state: SacrificialBridgeState = matchedOv?.state ?? 'auto';
    let active = state === 'on' ? true : state === 'off' ? false : defaultPolicy !== 'off';
    let thicknessMM = matchedOv?.thicknessMM ?? options.layerHeightMM;
    if (typeof thicknessMM !== 'number' || !Number.isFinite(thicknessMM) || thicknessMM <= 0) {
      diagnostics.push({
        severity: 'warning',
        code: 'INVALID_LAYER_HEIGHT',
        ...(setupId ? { setupId } : {}),
        targetId: cand.holeKey,
        topoKey: cand.holeKey,
        message: `Sacrificial bridge override "${cand.holeKey}" has invalid thicknessMM (${String(thicknessMM)}).`,
      });
      active = false;
      thicknessMM = options.layerHeightMM;
    }

    if (active && thicknessMM > cand.boreExtentAboveMM + 1e-6) {
      diagnostics.push({
        severity: 'warning',
        code: 'BRIDGE_EXCEEDS_BORE_DEPTH',
        ...(setupId ? { setupId } : {}),
        targetId: cand.holeKey,
        topoKey: cand.holeKey,
        message: `Sacrificial bridge thickness (${thicknessMM} mm) exceeds bore extent above step (${cand.boreExtentAboveMM.toFixed(3)} mm) on "${cand.holeKey}"; clamped to bore depth.`,
      });
      thicknessMM = cand.boreExtentAboveMM;
    }

    const rawOverlap = matchedOv?.radialOverlapMM ?? 0;
    const radialOverlapMM = Number.isFinite(rawOverlap) && rawOverlap >= 0 ? rawOverlap : 0;

    resolved.push({
      holeKey: cand.holeKey,
      stepFaceKey: cand.stepFaceKey,
      boreFaceKey: cand.boreFaceKey,
      bodyIndex: cand.bodyIndex,
      kind: cand.kind,
      state,
      active,
      center: cand.center,
      axis: buildDir,
      boreRadiusMM: cand.boreRadiusMM,
      membraneRadiusMM: cand.boreRadiusMM + radialOverlapMM,
      ...(cand.outerRadiusMM !== undefined ? { outerRadiusMM: cand.outerRadiusMM } : {}),
      stepElevationMM: cand.stepElevationMM,
      boreExtentAboveMM: cand.boreExtentAboveMM,
      thicknessMM,
    });
  }

  // Handle unmatched overrides: 'on' tries forced bore lookup; unknown TopoKeys emit structured warning without crashing.
  for (let oi = 0; oi < overrides.length; oi++) {
    if (matchedOverrides.has(oi)) continue;
    const ov = overrides[oi];
    if (ov.state === 'on') {
      const forced = findForcedBoreByTopoKey(indices, ov.holeKey, buildDir);
      if (forced) {
        let thicknessMM = ov.thicknessMM ?? options.layerHeightMM;
        let active = true;
        if (typeof thicknessMM !== 'number' || !Number.isFinite(thicknessMM) || thicknessMM <= 0) {
          diagnostics.push({
            severity: 'warning',
            code: 'INVALID_LAYER_HEIGHT',
            ...(setupId ? { setupId } : {}),
            targetId: ov.holeKey,
            topoKey: ov.holeKey,
            message: `Forced sacrificial bridge "${ov.holeKey}" has invalid thicknessMM (${String(thicknessMM)}).`,
          });
          active = false;
          thicknessMM = options.layerHeightMM;
        }
        if (active && thicknessMM > forced.boreExtentAboveMM + 1e-6) {
          thicknessMM = forced.boreExtentAboveMM;
        }
        const rawOverlap = ov.radialOverlapMM ?? 0;
        const radialOverlapMM = Number.isFinite(rawOverlap) && rawOverlap >= 0 ? rawOverlap : 0;
        resolved.push({
          holeKey: forced.holeKey,
          stepFaceKey: forced.stepFaceKey,
          boreFaceKey: forced.boreFaceKey,
          bodyIndex: forced.bodyIndex,
          kind: 'forced-bore',
          state: 'on',
          active,
          center: forced.center,
          axis: buildDir,
          boreRadiusMM: forced.boreRadiusMM,
          membraneRadiusMM: forced.boreRadiusMM + radialOverlapMM,
          stepElevationMM: forced.stepElevationMM,
          boreExtentAboveMM: forced.boreExtentAboveMM,
          thicknessMM,
        });
        continue;
      }
    }
    diagnostics.push({
      severity: 'warning',
      code: 'UNRESOLVED_TOPO_KEY',
      ...(setupId ? { setupId } : {}),
      targetId: ov.holeKey,
      topoKey: ov.holeKey,
      message: `Sacrificial bridge override references TopoKey "${ov.holeKey}", which was not found on the evaluated B-Rep.`,
    });
  }

  return {
    bridges: resolved,
    activeBridges: resolved.filter(b => b.active),
    buildDirection: buildDir,
    layerHeightMM: options.layerHeightMM,
    diagnostics,
  };
}

/**
 * Generates a closed, watertight, strictly outward-oriented manifold cylindrical disc mesh
 * for a single 1-layer sacrificial bridge spanning `[stepElevationMM, stepElevationMM + thicknessMM]`.
 */
export function buildSacrificialBridgeMesh(
  bridge: SacrificialBridgeCandidate,
  segments?: number,
): SacrificialBridgeMesh {
  const r = bridge.membraneRadiusMM;
  const h = bridge.thicknessMM;
  const n = segments !== undefined && Number.isInteger(segments) && segments >= 12
    ? segments
    : Math.max(32, Math.min(96, Math.ceil((2 * Math.PI) / Math.acos(Math.max(-1, Math.min(1, 1 - 0.005 / Math.max(0.5, r)))))));

  const { u, v, w } = orthonormalBasis(bridge.axis);
  const cBot = bridge.center;
  const cTop = add(bridge.center, scale(w, h));

  // Vertex layout: 0 = bottom center, 1..n = bottom ring, n+1 = top center, n+2..2n+1 = top ring
  const vCount = 2 * n + 2;
  const positions = new Float32Array(vCount * 3);
  const setVertex = (idx: number, p: Vec3) => {
    positions[idx * 3] = p[0];
    positions[idx * 3 + 1] = p[1];
    positions[idx * 3 + 2] = p[2];
  };

  setVertex(0, cBot);
  setVertex(n + 1, cTop);
  for (let i = 0; i < n; i++) {
    const theta = (2 * Math.PI * i) / n;
    const ct = Math.cos(theta) * r;
    const st = Math.sin(theta) * r;
    const radial: Vec3 = [
      u[0] * ct + v[0] * st,
      u[1] * ct + v[1] * st,
      u[2] * ct + v[2] * st,
    ];
    setVertex(1 + i, add(cBot, radial));
    setVertex(n + 2 + i, add(cTop, radial));
  }

  // Triangles: n bottom cap + n top cap + 2n cylindrical side wall = 4n triangles
  const indices = new Uint32Array(4 * n * 3);
  let ptr = 0;
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const b0 = 1 + i;
    const b1 = 1 + next;
    const t0 = n + 2 + i;
    const t1 = n + 2 + next;

    // Bottom cap (outward normal = -w)
    indices[ptr++] = 0;
    indices[ptr++] = b1;
    indices[ptr++] = b0;

    // Top cap (outward normal = +w)
    indices[ptr++] = n + 1;
    indices[ptr++] = t0;
    indices[ptr++] = t1;

    // Side wall (outward normal = radial)
    indices[ptr++] = b0;
    indices[ptr++] = b1;
    indices[ptr++] = t1;

    indices[ptr++] = b0;
    indices[ptr++] = t1;
    indices[ptr++] = t0;
  }

  // Exact polygon-disc volume = (n/2) * r^2 * sin(2*pi/n) * h
  const signedVolumeMM3 = 0.5 * n * r * r * Math.sin((2 * Math.PI) / n) * h;

  return {
    holeKey: bridge.holeKey,
    positions,
    indices,
    thicknessMM: h,
    radiusMM: r,
    minElevationMM: bridge.stepElevationMM,
    maxElevationMM: bridge.stepElevationMM + h,
    signedVolumeMM3,
  };
}

/**
 * Synthesizes active sacrificial bridge discs into a NEW export-only mesh copy,
 * leaving the original B-Rep and base mesh 100% unmodified.
 */
export function synthesizeSacrificialBridgesIntoMesh(
  basePositions: ArrayLike<number>,
  baseIndices: ArrayLike<number>,
  bridges: readonly SacrificialBridgeCandidate[],
  options: { readonly segments?: number } = {},
): SynthesizedBridgeMeshResult {
  const active = bridges.filter(b => b.active);
  const built = active.map(b => buildSacrificialBridgeMesh(b, options.segments));

  let totalPosLen = basePositions.length;
  let totalIdxLen = baseIndices.length;
  for (const m of built) {
    totalPosLen += m.positions.length;
    totalIdxLen += m.indices.length;
  }

  const positions = new Float32Array(totalPosLen);
  const indices = new Uint32Array(totalIdxLen);
  for (let i = 0; i < basePositions.length; i++) positions[i] = basePositions[i];
  for (let i = 0; i < baseIndices.length; i++) indices[i] = baseIndices[i];

  let posOffset = basePositions.length;
  let idxOffset = baseIndices.length;
  let vertOffset = Math.floor(basePositions.length / 3);
  let addedTris = 0;

  for (const m of built) {
    positions.set(m.positions, posOffset);
    for (let i = 0; i < m.indices.length; i++) {
      indices[idxOffset + i] = m.indices[i] + vertOffset;
    }
    posOffset += m.positions.length;
    idxOffset += m.indices.length;
    vertOffset += Math.floor(m.positions.length / 3);
    addedTris += Math.floor(m.indices.length / 3);
  }

  return {
    positions,
    indices,
    baseTriangleCount: Math.floor(baseIndices.length / 3),
    addedTriangleCount: addedTris,
    bridgeCount: built.length,
    bridges: built,
  };
}

/** Builds translucent 3D viewport preview overlays for all detected/overridden sacrificial bridges. */
export function sacrificialBridgePreviewOverlays(
  bridges: readonly SacrificialBridgeCandidate[],
  segments = 48,
): readonly SacrificialBridgePreviewOverlay[] {
  return bridges.map(b => ({
    holeKey: b.holeKey,
    stepFaceKey: b.stepFaceKey,
    boreFaceKey: b.boreFaceKey,
    state: b.state,
    active: b.active,
    center: b.center,
    axis: b.axis,
    radiusMM: b.membraneRadiusMM,
    thicknessMM: b.thicknessMM,
    color: b.active ? '#F59E0B' : '#94A3B8',
    opacity: b.active ? 0.42 : 0.16,
    mesh: buildSacrificialBridgeMesh(b, segments),
  }));
}
