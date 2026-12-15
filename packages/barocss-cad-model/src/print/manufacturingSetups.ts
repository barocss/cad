// Non-destructive per-process manufacturing intent setups (FDM sacrificial bridges, 3MF modifier volumes,
// export-only STL/3MF synthesis, laser overlays, and 3D PMI callout orchestration) (#3901).
import { encodeBinaryStl, faceGeometry, type Brep } from '@barocss/cad';
import type {
  ManufacturingCallout,
  ManufacturingDiagnostic,
  ManufacturingModifier,
  ManufacturingModifierKind,
  ManufacturingSetup,
  ManufacturingSetupMode,
  SacrificialBridgeState,
  StudioDoc,
} from '../doc/types';
import { partBreps, type BodyResult } from '../engine/evaluate';
import { checkDocumentManufacturingSetups, diagnoseManufacturingSetupParams } from '../engine/manufacturingSetupCheck';
import { rotationMatrix } from '../engine/placement';
import { refusal } from '../engine/refusal';
import { add, cross, dot, len, scale, type Vec3 } from '../engine/vec3';
import {
  resolveManufacturingCallouts,
  type ResolvedManufacturingCallout3D,
} from '../drawing/manufacturingAnnotations3d';
import {
  buildSacrificialBridgeMesh,
  detectSacrificialBridges,
  sacrificialBridgePreviewOverlays,
  synthesizeSacrificialBridgesIntoMesh,
  type SacrificialBridgeCandidate,
  type SacrificialBridgeMesh,
  type SacrificialBridgePreviewOverlay,
} from './sacrificialBridge';
import {
  tessellateBrepForSlicer,
  verifyAndOrientManifoldMesh,
  type SlicerTessellationOption,
} from './slicer3mf';
import {
  colorOf,
  write3mf,
  type ThreeMfExtraFile,
  type ThreeMfItem,
  type ThreeMfMeshObject,
  type ThreeMfModel,
  type ThreeMfObject,
  type ThreeMfStats,
} from './threemf';

export const MANUFACTURING_3MF_MANIFEST_VERSION = 'barocss-mfg-3mf-v1' as const;

export interface ResolvedManufacturingModifier {
  readonly id: string;
  readonly name: string;
  readonly kind: ManufacturingModifierKind;
  readonly modifier: ManufacturingModifier;
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly signedVolumeMM3: number;
  readonly color: string;
  readonly opacity: number;
  /** Standard slicer modifier type (`support_enforcer`, `support_blocker`, or `modifier_part`). */
  readonly slicerVolumeType: 'support_enforcer' | 'support_blocker' | 'modifier_part';
  /** Key/value slicer metadata emitted into both 3MF `<metadatagroup>` and `Metadata/Slic3r_PE_model.config`. */
  readonly slicerMetadata: Readonly<Record<string, string>>;
}

export interface EvaluatedManufacturingSetup {
  readonly setup: ManufacturingSetup | null;
  readonly bridges: readonly SacrificialBridgeCandidate[];
  readonly activeBridges: readonly SacrificialBridgeCandidate[];
  readonly bridgeOverlays: readonly SacrificialBridgePreviewOverlay[];
  readonly modifiers: readonly ResolvedManufacturingModifier[];
  readonly callouts: readonly ResolvedManufacturingCallout3D[];
  readonly diagnostics: readonly ManufacturingDiagnostic[];
}

export interface ExportManufacturing3mfOptions {
  readonly setupId?: string;
  readonly title?: string;
  readonly quality?: SlicerTessellationOption;
  readonly bridgeSegments?: number;
  readonly uuid?: () => string;
  readonly date?: Date;
  readonly thumbnail?: Uint8Array;
}

export interface ExportManufacturing3mfResult {
  readonly ok: true;
  readonly bytes: Uint8Array;
  readonly stats: ThreeMfStats;
  readonly setupId: string | null;
  readonly setupMode: ManufacturingSetupMode | null;
  readonly bridges: readonly SacrificialBridgeMesh[];
  readonly modifiers: readonly ResolvedManufacturingModifier[];
  readonly callouts: readonly ResolvedManufacturingCallout3D[];
  readonly diagnostics: readonly ManufacturingDiagnostic[];
}

export interface ExportManufacturingStlOptions {
  readonly setupId?: string;
  readonly bodyKey?: string;
  readonly name?: string;
  readonly quality?: SlicerTessellationOption;
  readonly bridgeSegments?: number;
}

export interface ExportManufacturingStlResult {
  readonly ok: true;
  readonly bytes: Uint8Array;
  readonly setupId: string | null;
  readonly baseTriangleCount: number;
  readonly addedBridgeTriangles: number;
  readonly totalTriangleCount: number;
  readonly bridges: readonly SacrificialBridgeMesh[];
  readonly diagnostics: readonly ManufacturingDiagnostic[];
}

export interface LaserOverlayRegion {
  readonly id: string;
  readonly kind: 'laser-engrave' | 'laser-kerf';
  readonly layer: string;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly kerfMM?: number;
  readonly laserPowerPct?: number;
}

export interface ExportManufacturingLaserOverlayResult {
  readonly setupId: string | null;
  readonly kerfMM: number;
  readonly layers: readonly string[];
  readonly regions: readonly LaserOverlayRegion[];
  readonly kerfCallouts: readonly ResolvedManufacturingCallout3D[];
  readonly svg: string;
  readonly diagnostics: readonly ManufacturingDiagnostic[];
}

const MODIFIER_COLORS: Readonly<Record<ManufacturingModifierKind, string>> = {
  'support-enforcer': '#10B981',
  'support-blocker': '#EF4444',
  infill: '#3B82F6',
  'wall-count': '#8B5CF6',
  filament: '#F59E0B',
  'laser-engrave': '#EC4899',
  'laser-kerf': '#06B6D4',
};

const escXml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const isVec3 = (v: unknown): v is Vec3 =>
  Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x));

function stripSplitSuffix(name: string): string {
  const idx = name.indexOf('#');
  return idx >= 0 ? name.slice(0, idx) : name;
}

// ---------------------------------------------------------------------------
// 1. Non-Destructive Manufacturing Setup CRUD & Switching (Single Timeline)
// ---------------------------------------------------------------------------

/** Returns all manufacturing setups stored on `doc` (never mutates model nodes). */
export function listManufacturingSetups(doc: StudioDoc): readonly ManufacturingSetup[] {
  return doc.manufacturingSetups ?? [];
}

/** Returns the active manufacturing setup (or specific setup by `setupId`), falling back to the first setup. */
export function activeManufacturingSetup(doc: StudioDoc, setupId?: string): ManufacturingSetup | undefined {
  const setups = doc.manufacturingSetups ?? [];
  if (setupId !== undefined) return setups.find(s => s.id === setupId);
  return setups.find(s => s.active) ?? setups[0];
}

const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_SETUP_MODES = new Set<ManufacturingSetupMode>(['fdm', 'laser', 'cnc', 'weld']);

/** Adds a non-destructive process setup to `doc.manufacturingSetups` without altering `doc.nodes`. */
export function addManufacturingSetup(doc: StudioDoc, setup: ManufacturingSetup): StudioDoc {
  if (!setup.id?.trim() || FORBIDDEN_IDS.has(setup.id)) throw refusal('MFG_SETUP_INVALID', 'Manufacturing setup id must be a valid non-empty string.');
  if (!setup.name?.trim()) throw refusal('MFG_SETUP_INVALID', 'Manufacturing setup name must be non-empty.');
  if (!VALID_SETUP_MODES.has(setup.mode)) throw refusal('MFG_SETUP_INVALID', `Invalid manufacturing setup mode "${String(setup.mode)}".`);
  const prev = doc.manufacturingSetups ?? [];
  if (prev.some(s => s.id === setup.id)) {
    throw refusal('MFG_SETUP_INVALID', `Manufacturing setup "${setup.id}" already exists.`);
  }
  const makeActive = setup.active ?? prev.length === 0;
  const cloned = structuredClone(setup);
  cloned.active = makeActive;
  const next = prev.map(s => (makeActive && s.active ? { ...s, active: false } : s));
  next.push(cloned);
  const prob = checkDocumentManufacturingSetups({ manufacturingSetups: next });
  if (prob) throw refusal(prob.code, prob.message);
  return { ...doc, manufacturingSetups: next };
}

/** Updates fields of an existing manufacturing setup cleanly (preserving single active setup invariant). */
export function updateManufacturingSetup(
  doc: StudioDoc,
  setupId: string,
  patch: Partial<Omit<ManufacturingSetup, 'id'>>,
): StudioDoc {
  if (patch.mode !== undefined && !VALID_SETUP_MODES.has(patch.mode)) {
    throw refusal('MFG_SETUP_INVALID', `Invalid manufacturing setup mode "${String(patch.mode)}".`);
  }
  const prev = doc.manufacturingSetups ?? [];
  if (!prev.some(s => s.id === setupId)) {
    throw refusal('MFG_SETUP_UNKNOWN', `Manufacturing setup "${setupId}" was not found.`);
  }
  const activating = patch.active === true;
  const next = prev.map(s => {
    if (s.id === setupId) return { ...s, ...structuredClone(patch), id: s.id };
    if (activating && s.active) return { ...s, active: false };
    return s;
  });
  const prob = checkDocumentManufacturingSetups({ manufacturingSetups: next });
  if (prob) throw refusal(prob.code, prob.message);
  return { ...doc, manufacturingSetups: next };
}

/** Removes a manufacturing setup by ID; promotes the first remaining setup to active if needed. */
export function removeManufacturingSetup(doc: StudioDoc, setupId: string): StudioDoc {
  const prev = doc.manufacturingSetups ?? [];
  if (!prev.some(s => s.id === setupId)) {
    throw refusal('MFG_SETUP_UNKNOWN', `Manufacturing setup "${setupId}" was not found.`);
  }
  const remaining = prev.filter(s => s.id !== setupId);
  if (remaining.length === 0) {
    const out = { ...doc };
    delete out.manufacturingSetups;
    return out;
  }
  if (!remaining.some(s => s.active)) {
    remaining[0] = { ...remaining[0], active: true };
  }
  return { ...doc, manufacturingSetups: remaining };
}

/** Switches the active manufacturing setup on the same design timeline (e.g. "Print, FDM" <-> "CNC"). */
export function setActiveManufacturingSetup(doc: StudioDoc, setupId: string): StudioDoc {
  const prev = doc.manufacturingSetups ?? [];
  if (!prev.some(s => s.id === setupId)) {
    throw refusal('MFG_SETUP_UNKNOWN', `Manufacturing setup "${setupId}" was not found.`);
  }
  return {
    ...doc,
    manufacturingSetups: prev.map(s => ({ ...s, active: s.id === setupId })),
  };
}

/**
 * Sets or updates the persistent 3-state (`'auto' | 'on' | 'off'`) sacrificial bridge override
 * for a hole TopoKey inside an FDM setup.
 */
export function setSacrificialBridgeState(
  doc: StudioDoc,
  setupId: string,
  holeKey: string,
  state: SacrificialBridgeState,
  options: { readonly thicknessMM?: number; readonly radialOverlapMM?: number; readonly notes?: string } = {},
): StudioDoc {
  const prev = doc.manufacturingSetups ?? [];
  const target = prev.find(s => s.id === setupId);
  if (!target) throw refusal('MFG_SETUP_UNKNOWN', `Manufacturing setup "${setupId}" was not found.`);
  const key = holeKey.trim();
  if (!key) throw refusal('MFG_SETUP_INVALID', 'Sacrificial bridge holeKey must be non-empty.');

  const existing = [...(target.sacrificialBridges ?? [])];
  const entry = {
    holeKey: key,
    state,
    ...(options.thicknessMM !== undefined ? { thicknessMM: options.thicknessMM } : {}),
    ...(options.radialOverlapMM !== undefined ? { radialOverlapMM: options.radialOverlapMM } : {}),
    ...(options.notes ? { notes: options.notes } : {}),
  };
  const idx = existing.findIndex(e => stripSplitSuffix(e.holeKey) === stripSplitSuffix(key));
  if (idx >= 0) existing[idx] = entry;
  else existing.push(entry);

  return updateManufacturingSetup(doc, setupId, { sacrificialBridges: existing });
}

/** Adds or replaces a spatial/face modifier overlay on a manufacturing setup. */
export function upsertManufacturingModifier(
  doc: StudioDoc,
  setupId: string,
  modifier: ManufacturingModifier,
): StudioDoc {
  const target = (doc.manufacturingSetups ?? []).find(s => s.id === setupId);
  if (!target) throw refusal('MFG_SETUP_UNKNOWN', `Manufacturing setup "${setupId}" was not found.`);
  if (!modifier.id?.trim() || FORBIDDEN_IDS.has(modifier.id)) throw refusal('MFG_SETUP_INVALID', 'Manufacturing modifier id must be a valid non-empty string.');
  const existing = [...(target.modifiers ?? [])];
  const idx = existing.findIndex(m => m.id === modifier.id);
  const copy = structuredClone(modifier);
  if (idx >= 0) existing[idx] = copy;
  else existing.push(copy);
  return updateManufacturingSetup(doc, setupId, { modifiers: existing });
}

/** Removes a modifier overlay by ID from a manufacturing setup. */
export function removeManufacturingModifier(doc: StudioDoc, setupId: string, modifierId: string): StudioDoc {
  const target = (doc.manufacturingSetups ?? []).find(s => s.id === setupId);
  if (!target) throw refusal('MFG_SETUP_UNKNOWN', `Manufacturing setup "${setupId}" was not found.`);
  return updateManufacturingSetup(doc, setupId, {
    modifiers: (target.modifiers ?? []).filter(m => m.id !== modifierId),
  });
}

/** Adds or replaces a 3D TopoKey-anchored callout on a manufacturing setup. */
export function upsertManufacturingCallout(
  doc: StudioDoc,
  setupId: string,
  callout: ManufacturingCallout,
): StudioDoc {
  const target = (doc.manufacturingSetups ?? []).find(s => s.id === setupId);
  if (!target) throw refusal('MFG_SETUP_UNKNOWN', `Manufacturing setup "${setupId}" was not found.`);
  if (!callout.id?.trim() || FORBIDDEN_IDS.has(callout.id)) throw refusal('MFG_SETUP_INVALID', 'Manufacturing callout id must be a valid non-empty string.');
  const existing = [...(target.callouts ?? [])];
  const idx = existing.findIndex(c => c.id === callout.id);
  const copy = structuredClone(callout);
  if (idx >= 0) existing[idx] = copy;
  else existing.push(copy);
  return updateManufacturingSetup(doc, setupId, { callouts: existing });
}

/** Removes a 3D callout by ID from a manufacturing setup. */
export function removeManufacturingCallout(doc: StudioDoc, setupId: string, calloutId: string): StudioDoc {
  const target = (doc.manufacturingSetups ?? []).find(s => s.id === setupId);
  if (!target) throw refusal('MFG_SETUP_UNKNOWN', `Manufacturing setup "${setupId}" was not found.`);
  return updateManufacturingSetup(doc, setupId, {
    callouts: (target.callouts ?? []).filter(c => c.id !== calloutId),
  });
}

// ---------------------------------------------------------------------------
// 2. Watertight Manifold Modifier Volume Meshes
// ---------------------------------------------------------------------------

function buildOrientedBoxMesh(
  center: Vec3,
  size: Vec3,
  rotDeg?: Vec3,
): { readonly positions: Float32Array; readonly indices: Uint32Array } {
  const hx = size[0] * 0.5;
  const hy = size[1] * 0.5;
  const hz = size[2] * 0.5;
  const corners: readonly Vec3[] = [
    [-hx, -hy, -hz],
    [hx, -hy, -hz],
    [hx, hy, -hz],
    [-hx, hy, -hz],
    [-hx, -hy, hz],
    [hx, -hy, hz],
    [hx, hy, hz],
    [-hx, hy, hz],
  ];
  const R = rotDeg ? rotationMatrix(rotDeg) : null;
  const positions = new Float32Array(8 * 3);
  for (let i = 0; i < 8; i++) {
    const c = corners[i];
    const rx = R ? R[0] * c[0] + R[1] * c[1] + R[2] * c[2] : c[0];
    const ry = R ? R[3] * c[0] + R[4] * c[1] + R[5] * c[2] : c[1];
    const rz = R ? R[6] * c[0] + R[7] * c[1] + R[8] * c[2] : c[2];
    positions[i * 3] = center[0] + rx;
    positions[i * 3 + 1] = center[1] + ry;
    positions[i * 3 + 2] = center[2] + rz;
  }
  // Outward-facing CCW triangles (12 triangles, 8 vertices, closed manifold)
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // -Z bottom
    4, 5, 6, 4, 6, 7, // +Z top
    0, 1, 5, 0, 5, 4, // -Y front
    2, 3, 7, 2, 7, 6, // +Y back
    0, 4, 7, 0, 7, 3, // -X left
    1, 2, 6, 1, 6, 5, // +X right
  ]);
  return { positions, indices };
}

function buildCylinderVolumeMesh(
  origin: Vec3,
  rawAxis: Vec3,
  radius: number,
  height: number,
  segments = 36,
): { readonly positions: Float32Array; readonly indices: Uint32Array } {
  const aLen = len(rawAxis);
  const w: Vec3 = scale(rawAxis, 1 / aLen);
  const ref: Vec3 = Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const uRaw = cross(ref, w);
  const u: Vec3 = scale(uRaw, 1 / len(uRaw));
  const v = cross(w, u);
  const cTop = add(origin, scale(w, height));
  const positions = new Float32Array((2 * segments + 2) * 3);
  const put = (idx: number, p: Vec3) => {
    positions[idx * 3] = p[0];
    positions[idx * 3 + 1] = p[1];
    positions[idx * 3 + 2] = p[2];
  };
  put(0, origin);
  put(segments + 1, cTop);
  for (let i = 0; i < segments; i++) {
    const th = (2 * Math.PI * i) / segments;
    const ct = Math.cos(th) * radius;
    const st = Math.sin(th) * radius;
    const radial: Vec3 = [u[0] * ct + v[0] * st, u[1] * ct + v[1] * st, u[2] * ct + v[2] * st];
    put(1 + i, add(origin, radial));
    put(segments + 2 + i, add(cTop, radial));
  }
  const indices = new Uint32Array(4 * segments * 3);
  let ptr = 0;
  for (let i = 0; i < segments; i++) {
    const next = (i + 1) % segments;
    const b0 = 1 + i;
    const b1 = 1 + next;
    const t0 = segments + 2 + i;
    const t1 = segments + 2 + next;
    indices[ptr++] = 0; indices[ptr++] = b1; indices[ptr++] = b0;
    indices[ptr++] = segments + 1; indices[ptr++] = t0; indices[ptr++] = t1;
    indices[ptr++] = b0; indices[ptr++] = b1; indices[ptr++] = t1;
    indices[ptr++] = b0; indices[ptr++] = t1; indices[ptr++] = t0;
  }
  return { positions, indices };
}

function safePartBrepsList(
  doc: StudioDoc,
  override?: readonly { readonly key: string; readonly brep: Brep }[],
): readonly { readonly key: string; readonly brep: Brep }[] {
  if (override) return override;
  try {
    return partBreps(doc);
  } catch {
    return [];
  }
}

function buildFaceRegionMesh(
  bodies: readonly BodyResult[],
  brepByKey: ReadonlyMap<string, Brep>,
  faceKey: string,
  offsetMM: number,
  depthMM: number,
  inwardSkin: boolean,
): { readonly positions: Float32Array; readonly indices: Uint32Array } | null {
  if (typeof faceKey !== 'string' || !faceKey.trim()) return null;
  const target = faceKey.trim();
  const targetBase = stripSplitSuffix(target);

  for (const body of bodies) {
    const mesh = body.mesh;
    const matchingFaceIndices: number[] = [];
    for (let fi = 0; fi < mesh.faces.length; fi++) {
      const fn = mesh.faces[fi].name;
      if (fn === target || stripSplitSuffix(fn) === targetBase) {
        matchingFaceIndices.push(fi);
      }
    }
    if (matchingFaceIndices.length === 0) continue;

    // Determine exact plane normal from B-Rep when available, else DisplayMesh face normal
    let n: Vec3 = [mesh.faces[matchingFaceIndices[0]].normal[0], mesh.faces[matchingFaceIndices[0]].normal[1], mesh.faces[matchingFaceIndices[0]].normal[2]];
    const brep = brepByKey.get(body.key);
    if (brep) {
      const bf = brep.faces.find(f => (f.name ?? f.id) === target || stripSplitSuffix(f.name ?? f.id) === targetBase);
      if (bf) {
        const g = faceGeometry(bf);
        if (g.kind === 'plane') n = [g.n[0], g.n[1], g.n[2]];
      }
    }
    const nLen = len(n);
    const w: Vec3 = nLen > 1e-12 ? scale(n, 1 / nLen) : [0, 0, 1];
    const ref: Vec3 = Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const uRaw = cross(ref, w);
    const u: Vec3 = scale(uRaw, 1 / len(uRaw));
    const v = cross(w, u);

    const faceSet = new Set(matchingFaceIndices);
    let minU = Infinity; let maxU = -Infinity;
    let minV = Infinity; let maxV = -Infinity;
    let minW = Infinity; let maxW = -Infinity;
    const vCount = Math.floor(mesh.positions.length / 3);
    for (let vi = 0; vi < vCount; vi++) {
      if (!faceSet.has(mesh.faceOfVertex[vi])) continue;
      const p: Vec3 = [mesh.positions[vi * 3], mesh.positions[vi * 3 + 1], mesh.positions[vi * 3 + 2]];
      const pu = dot(p, u);
      const pv = dot(p, v);
      const pw = dot(p, w);
      if (pu < minU) minU = pu; if (pu > maxU) maxU = pu;
      if (pv < minV) minV = pv; if (pv > maxV) maxV = pv;
      if (pw < minW) minW = pw; if (pw > maxW) maxW = pw;
    }
    if (!Number.isFinite(minU)) continue;
    const su = Math.max(0.2, maxU - minU);
    const sv = Math.max(0.2, maxV - minV);
    // Solid skin modifiers (infill / wall-count / filament) extrude inward into the body skin so slicers intersect the layers;
    // support / laser overlays extrude outward from the face.
    const wBase = inwardSkin ? maxW + offsetMM - depthMM : maxW + offsetMM;
    const wTop = wBase + depthMM;
    const u0 = minU; const u1 = minU + su;
    const v0 = minV; const v1 = minV + sv;

    const pt = (cu: number, cv: number, cw: number): Vec3 => [
      u[0] * cu + v[0] * cv + w[0] * cw,
      u[1] * cu + v[1] * cv + w[1] * cw,
      u[2] * cu + v[2] * cv + w[2] * cw,
    ];
    const corners: readonly Vec3[] = [
      pt(u0, v0, wBase),
      pt(u1, v0, wBase),
      pt(u1, v1, wBase),
      pt(u0, v1, wBase),
      pt(u0, v0, wTop),
      pt(u1, v0, wTop),
      pt(u1, v1, wTop),
      pt(u0, v1, wTop),
    ];
    const positions = new Float32Array(8 * 3);
    for (let i = 0; i < 8; i++) {
      positions[i * 3] = corners[i][0];
      positions[i * 3 + 1] = corners[i][1];
      positions[i * 3 + 2] = corners[i][2];
    }
    const indices = new Uint32Array([
      0, 2, 1, 0, 3, 2,
      4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4,
      2, 3, 7, 2, 7, 6,
      0, 4, 7, 0, 7, 3,
      1, 2, 6, 1, 6, 5,
    ]);
    return { positions, indices };
  }
  return null;
}

function buildSlicerModifierMetadata(mod: ManufacturingModifier): {
  readonly slicerVolumeType: 'support_enforcer' | 'support_blocker' | 'modifier_part';
  readonly slicerMetadata: Record<string, string>;
} {
  const slicerMetadata: Record<string, string> = {};
  let slicerVolumeType: 'support_enforcer' | 'support_blocker' | 'modifier_part' = 'modifier_part';

  if (mod.kind === 'support-enforcer') {
    slicerVolumeType = 'support_enforcer';
    slicerMetadata.support_enforcer = '1';
  } else if (mod.kind === 'support-blocker') {
    slicerVolumeType = 'support_blocker';
    slicerMetadata.support_blocker = '1';
  } else if (mod.kind === 'infill') {
    if (mod.infillDensityPct !== undefined && Number.isFinite(mod.infillDensityPct)) {
      slicerMetadata.fill_density = `${mod.infillDensityPct}%`;
    }
    if (mod.infillPattern) slicerMetadata.fill_pattern = mod.infillPattern;
    if (mod.wallLoops !== undefined && Number.isInteger(mod.wallLoops)) {
      slicerMetadata.perimeters = String(mod.wallLoops);
    }
  } else if (mod.kind === 'wall-count') {
    if (mod.wallLoops !== undefined && Number.isInteger(mod.wallLoops)) {
      slicerMetadata.perimeters = String(mod.wallLoops);
    }
  } else if (mod.kind === 'filament') {
    if (mod.filamentSlot !== undefined && Number.isInteger(mod.filamentSlot)) {
      slicerMetadata.extruder = String(mod.filamentSlot);
    }
    if (mod.material) slicerMetadata.material = mod.material;
  } else if (mod.kind === 'laser-engrave') {
    slicerMetadata.laser_layer = mod.laserLayer ?? 'ENGRAVE';
    if (mod.laserPowerPct !== undefined && Number.isFinite(mod.laserPowerPct)) {
      slicerMetadata.laser_power_pct = String(mod.laserPowerPct);
    }
  } else if (mod.kind === 'laser-kerf') {
    slicerMetadata.laser_layer = mod.laserLayer ?? 'KERF';
    if (mod.kerfMM !== undefined && Number.isFinite(mod.kerfMM)) {
      slicerMetadata.kerf_mm = String(mod.kerfMM);
    }
  }

  return { slicerVolumeType, slicerMetadata };
}

function resolveModifiersForSetup(
  setup: ManufacturingSetup,
  bodies: readonly BodyResult[],
  brepByKey: ReadonlyMap<string, Brep>,
  diagnostics: ManufacturingDiagnostic[],
): ResolvedManufacturingModifier[] {
  const resolved: ResolvedManufacturingModifier[] = [];

  for (const mod of setup.modifiers ?? []) {
    if (!mod || typeof mod !== 'object' || mod.enabled === false || !mod.volume || typeof mod.volume !== 'object') continue;

    let rawMesh: { readonly positions: Float32Array; readonly indices: Uint32Array } | null = null;
    if (mod.volume.kind === 'box') {
      const { center, size, rotation } = mod.volume;
      const valid =
        isVec3(center) &&
        isVec3(size) &&
        size.every(s => s > 0) &&
        (rotation === undefined || isVec3(rotation));
      if (!valid) continue;
      rawMesh = buildOrientedBoxMesh(center, size, rotation);
    } else if (mod.volume.kind === 'cylinder') {
      const { origin, axis, radius, height } = mod.volume;
      const valid =
        isVec3(origin) &&
        isVec3(axis) &&
        len(axis) > 1e-12 &&
        typeof radius === 'number' && Number.isFinite(radius) && radius > 0 &&
        typeof height === 'number' && Number.isFinite(height) && height > 0;
      if (!valid) continue;
      rawMesh = buildCylinderVolumeMesh(origin, axis, radius, height);
    } else if (mod.volume.kind === 'face-region') {
      if (typeof mod.volume.faceKey !== 'string' || !mod.volume.faceKey.trim()) continue;
      const offsetMM = mod.volume.offsetMM ?? 0;
      const depthMM = mod.volume.depthMM ?? 1;
      if (typeof offsetMM !== 'number' || !Number.isFinite(offsetMM) || typeof depthMM !== 'number' || !Number.isFinite(depthMM) || depthMM <= 0) continue;
      const inwardSkin = mod.kind === 'infill' || mod.kind === 'wall-count' || mod.kind === 'filament';
      rawMesh = buildFaceRegionMesh(bodies, brepByKey, mod.volume.faceKey, offsetMM, depthMM, inwardSkin);
      if (!rawMesh) {
        diagnostics.push({
          severity: 'warning',
          code: 'UNRESOLVED_TOPO_KEY',
          setupId: setup.id,
          targetId: mod.id,
          topoKey: mod.volume.faceKey,
          message: `Modifier "${mod.id}" (${mod.kind}) references missing face TopoKey "${mod.volume.faceKey}".`,
        });
        continue;
      }
    }

    if (!rawMesh) continue;
    const oriented = verifyAndOrientManifoldMesh(rawMesh.positions, rawMesh.indices);
    const { slicerVolumeType, slicerMetadata } = buildSlicerModifierMetadata(mod);
    const resolvedColor = (mod.color ? colorOf(mod.color) : null) ?? MODIFIER_COLORS[mod.kind];

    resolved.push({
      id: mod.id,
      name: mod.name?.trim() || `${mod.kind} (${mod.id})`,
      kind: mod.kind,
      modifier: mod,
      positions: oriented.positions,
      indices: oriented.indices,
      signedVolumeMM3: oriented.signedVolumeMm3,
      color: resolvedColor,
      opacity: 0.32,
      slicerVolumeType,
      slicerMetadata,
    });
  }

  return resolved;
}

// ---------------------------------------------------------------------------
// 3. Unified Setup Evaluation, 3MF Modifier + Bridge Export, STL & Laser Export
// ---------------------------------------------------------------------------

/**
 * Evaluates the active (or specified) `ManufacturingSetup` non-destructively against evaluated `BodyResult`s:
 * returns detected/overridden sacrificial bridges, translucent viewport overlays, resolved modifier volumes,
 * 3D TopoKey callouts, and structured diagnostics without ever modifying the source B-Rep.
 */
export function evaluateManufacturingSetup(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: {
    readonly setupId?: string;
    readonly bridgeSegments?: number;
    readonly breps?: readonly { readonly key: string; readonly brep: Brep }[];
  } = {},
): EvaluatedManufacturingSetup {
  const setup = activeManufacturingSetup(doc, options.setupId) ?? null;
  if (!setup) {
    return {
      setup: null,
      bridges: [],
      activeBridges: [],
      bridgeOverlays: [],
      modifiers: [],
      callouts: [],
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

  const diagnostics: ManufacturingDiagnostic[] = [...diagnoseManufacturingSetupParams(setup)];
  const brepEntries = safePartBrepsList(doc, options.breps);
  const brepByKey = new Map(brepEntries.map(e => [e.key, e.brep]));
  const bodyKeySet = new Set(bodies.map(b => b.key));
  const breps: Brep[] = brepEntries
    .filter(e => bodyKeySet.size === 0 || bodyKeySet.has(e.key))
    .map(e => e.brep);

  let bridges: readonly SacrificialBridgeCandidate[] = [];
  let activeBridges: readonly SacrificialBridgeCandidate[] = [];
  let bridgeOverlays: readonly SacrificialBridgePreviewOverlay[] = [];

  if (setup.mode === 'fdm' && breps.length > 0) {
    const layerHeightMM = setup.layerHeightMM ?? 0.2;
    const detected = detectSacrificialBridges(breps, {
      layerHeightMM,
      buildDirection: setup.buildDirection,
      defaultPolicy: setup.sacrificialBridgesDefault ?? 'auto',
      overrides: setup.sacrificialBridges,
      setupId: setup.id,
      mode: setup.mode,
    });
    bridges = detected.bridges;
    activeBridges = detected.activeBridges;
    bridgeOverlays = sacrificialBridgePreviewOverlays(detected.bridges, options.bridgeSegments ?? 48);
    // Avoid duplicating INVALID_LAYER_HEIGHT / INVALID_BUILD_DIRECTION already reported by diagnoseManufacturingSetupParams
    for (const d of detected.diagnostics) {
      const dup = diagnostics.some(existing => existing.code === d.code && existing.setupId === d.setupId && existing.targetId === d.targetId);
      if (!dup) diagnostics.push(d);
    }
  }

  const modifiers = resolveModifiersForSetup(setup, bodies, brepByKey, diagnostics);
  const calloutRes = resolveManufacturingCallouts(doc, bodies, { setupId: setup.id, breps: brepEntries });
  diagnostics.push(...calloutRes.diagnostics);

  return {
    setup,
    bridges,
    activeBridges,
    bridgeOverlays,
    modifiers,
    callouts: calloutRes.callouts,
    diagnostics,
  };
}

/**
 * Exports a slicer-ready `.3mf` package combining the part's visible bodies, export-only FDM 1-layer
 * sacrificial print bridges (exact `layerHeightMM` thickness, never mutating source B-Rep), and
 * valid 3MF modifier volumes (`support-enforcer`, `support-blocker`, `infill`, `wall-count`, `filament`)
 * with embedded `Metadata/Slic3r_PE_model.config` and `Metadata/barocss_manufacturing.json`.
 */
export async function exportManufacturing3mf(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: ExportManufacturing3mfOptions = {},
): Promise<ExportManufacturing3mfResult | { readonly ok: false; readonly error: string; readonly diagnostics: readonly ManufacturingDiagnostic[] }> {
  if (!bodies.length) {
    return { ok: false, error: 'exportManufacturing3mf requires at least one evaluated body.', diagnostics: [] };
  }

  const brepEntries = safePartBrepsList(doc);
  const brepByKey = new Map(brepEntries.map(e => [e.key, e.brep]));
  const evaluated = evaluateManufacturingSetup(doc, bodies, {
    setupId: options.setupId,
    bridgeSegments: options.bridgeSegments,
    breps: brepEntries,
  });
  const setup = evaluated.setup;
  const title = options.title ?? setup?.name ?? 'BaroCSS Manufacturing Print';
  const quality = options.quality ?? 'fine';

  const objects: ThreeMfObject[] = [];
  const mainBodyObjectIndices: number[] = [];
  const bridgeMeshes: SacrificialBridgeMesh[] = [];
  const bridgeObjectIndices: number[] = [];
  const modifierObjectEntries: { readonly objectIndex: number; readonly mod: ResolvedManufacturingModifier }[] = [];

  // 1. Primary solid body meshes (read-only export copies)
  for (let bi = 0; bi < bodies.length; bi++) {
    const body = bodies[bi];
    const bodyBrep = brepByKey.get(body.key);
    let pos: ArrayLike<number>;
    let idx: ArrayLike<number>;
    if (bodyBrep) {
      const tess = tessellateBrepForSlicer(bodyBrep, quality);
      pos = tess.mesh.positions;
      idx = tess.mesh.indices;
    } else {
      pos = body.mesh.positions;
      idx = body.mesh.indices;
    }
    const check = verifyAndOrientManifoldMesh(pos, idx);
    const objIdx = objects.length;
    const obj: ThreeMfMeshObject = {
      name: body.key || `Body ${bi + 1}`,
      positions: check.positions,
      indices: check.indices,
      material: 'PLA',
      color: '#B4B8BE',
      objectType: 'model',
      metadata: {
        'barocss:role': 'part-body',
        ...(setup ? { 'barocss:setupId': setup.id, 'barocss:setupMode': setup.mode } : {}),
      },
    };
    objects.push(obj);
    mainBodyObjectIndices.push(objIdx);
  }

  // 2. Export-only 1-layer FDM sacrificial print bridges (exact `layerHeightMM` thickness)
  for (const bridge of evaluated.activeBridges) {
    const built = buildSacrificialBridgeMesh(bridge, options.bridgeSegments);
    bridgeMeshes.push(built);
    const objIdx = objects.length;
    objects.push({
      name: `Sacrificial Bridge (${bridge.holeKey})`,
      positions: built.positions,
      indices: built.indices,
      material: 'PLA',
      color: '#F59E0B',
      objectType: 'model',
      metadata: {
        'barocss:role': 'sacrificial-bridge',
        'barocss:holeKey': bridge.holeKey,
        'barocss:stepFaceKey': bridge.stepFaceKey,
        'barocss:thicknessMM': String(built.thicknessMM),
        'barocss:radiusMM': String(built.radiusMM),
        'barocss:minElevationMM': String(built.minElevationMM),
        'barocss:maxElevationMM': String(built.maxElevationMM),
      },
    });
    bridgeObjectIndices.push(objIdx);
  }

  // 3. Spatial & face-anchored 3MF modifier volumes (non-laser FDM/slicer modifiers)
  const threeMfModifiers = evaluated.modifiers.filter(
    m => m.kind !== 'laser-engrave' && m.kind !== 'laser-kerf',
  );
  for (const mod of threeMfModifiers) {
    const objIdx = objects.length;
    const meta: Record<string, string> = {
      'barocss:role': 'modifier-volume',
      'barocss:modifierId': mod.id,
      'barocss:modifierKind': mod.kind,
      'barocss:slicerVolumeType': mod.slicerVolumeType,
    };
    for (const [k, v] of Object.entries(mod.slicerMetadata)) {
      meta[`barocss:${k}`] = v;
    }
    objects.push({
      name: mod.name,
      positions: mod.positions,
      indices: mod.indices,
      material: mod.modifier.material ?? 'Modifier',
      color: mod.color,
      objectType: 'other',
      metadata: meta,
    });
    modifierObjectEntries.push({ objectIndex: objIdx, mod });
  }

  // 4. Composite object & build items (aligning part + bridges + modifier volumes in one assembly frame)
  const firstObjectId = 3; // matches write3mf's `firstObject = 3`
  let items: ThreeMfItem[];
  let rootObjectId: number;
  const partChildIndices = [...mainBodyObjectIndices, ...bridgeObjectIndices];
  const allCompositeChildren = [
    ...partChildIndices,
    ...modifierObjectEntries.map(m => m.objectIndex),
  ];

  if (allCompositeChildren.length > 1) {
    const compIdx = objects.length;
    objects.push({
      name: title,
      material: '',
      color: '',
      objectType: 'model',
      components: allCompositeChildren.map(object => ({ object })),
      ...(setup ? { metadata: { 'barocss:setupId': setup.id, 'barocss:setupMode': setup.mode } } : {}),
    });
    rootObjectId = firstObjectId + compIdx;
    items = [{ object: compIdx, name: title }];
  } else {
    rootObjectId = firstObjectId + mainBodyObjectIndices[0];
    items = [{ object: mainBodyObjectIndices[0], name: title }];
  }

  // 5. Embedded slicer modifier volume config (`Metadata/Slic3r_PE_model.config`) + BaroCSS manifest
  const extraFiles: ThreeMfExtraFile[] = [];
  const enc = new TextEncoder();

  if (modifierObjectEntries.length > 0 || bridgeObjectIndices.length > 0) {
    const volLines: string[] = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<config>',
      `  <object id="${rootObjectId}">`,
      `    <metadata type="object" key="name" value="${escXml(title)}"/>`,
    ];
    const triLastId = (obj: ThreeMfObject): number =>
      'indices' in obj && obj.indices ? Math.max(0, Math.floor(obj.indices.length / 3) - 1) : 0;
    for (const bi of mainBodyObjectIndices) {
      const obj = objects[bi];
      volLines.push(
        `    <volume firstid="0" lastid="${triLastId(obj)}">`,
        `      <metadata type="volume" key="name" value="${escXml(obj.name)}"/>`,
        `      <metadata type="volume" key="source_object_id" value="${firstObjectId + bi}"/>`,
        `      <metadata type="volume" key="modifier" value="0"/>`,
        `    </volume>`,
      );
    }
    for (const bri of bridgeObjectIndices) {
      const obj = objects[bri];
      volLines.push(
        `    <volume firstid="0" lastid="${triLastId(obj)}">`,
        `      <metadata type="volume" key="name" value="${escXml(obj.name)}"/>`,
        `      <metadata type="volume" key="source_object_id" value="${firstObjectId + bri}"/>`,
        `      <metadata type="volume" key="modifier" value="0"/>`,
        `      <metadata type="volume" key="barocss_role" value="sacrificial_bridge"/>`,
        `    </volume>`,
      );
    }
    for (const { objectIndex, mod } of modifierObjectEntries) {
      const obj = objects[objectIndex];
      volLines.push(
        `    <volume firstid="0" lastid="${triLastId(obj)}">`,
        `      <metadata type="volume" key="name" value="${escXml(mod.name)}"/>`,
        `      <metadata type="volume" key="source_object_id" value="${firstObjectId + objectIndex}"/>`,
        `      <metadata type="volume" key="modifier" value="1"/>`,
        `      <metadata type="volume" key="type" value="${escXml(mod.slicerVolumeType)}"/>`,
      );
      for (const [k, v] of Object.entries(mod.slicerMetadata)) {
        volLines.push(`      <metadata type="volume" key="${escXml(k)}" value="${escXml(v)}"/>`);
      }
      volLines.push(`    </volume>`);
    }
    volLines.push('  </object>', '</config>', '');
    extraFiles.push({
      name: 'Metadata/Slic3r_PE_model.config',
      data: enc.encode(volLines.join('\n')),
      deflate: true,
    });
  }

  const manifest = {
    contract: MANUFACTURING_3MF_MANIFEST_VERSION,
    setupId: setup?.id ?? null,
    setupName: setup?.name ?? null,
    setupMode: setup?.mode ?? null,
    layerHeightMM: setup?.layerHeightMM ?? null,
    sacrificialBridges: bridgeMeshes.map((bm, i) => ({
      objectId: firstObjectId + bridgeObjectIndices[i],
      holeKey: bm.holeKey,
      thicknessMM: bm.thicknessMM,
      radiusMM: bm.radiusMM,
      minElevationMM: bm.minElevationMM,
      maxElevationMM: bm.maxElevationMM,
      signedVolumeMM3: bm.signedVolumeMM3,
    })),
    modifierVolumes: modifierObjectEntries.map(({ objectIndex, mod }) => ({
      objectId: firstObjectId + objectIndex,
      id: mod.id,
      name: mod.name,
      kind: mod.kind,
      slicerVolumeType: mod.slicerVolumeType,
      settings: mod.slicerMetadata,
      signedVolumeMM3: mod.signedVolumeMM3,
    })),
    callouts: evaluated.callouts.filter(c => c.resolved).map(c => ({
      id: c.id,
      kind: c.callout.kind,
      topoKey: c.matchedTopoKey,
      text: c.text,
      anchorPointMM: c.anchorPointMM,
    })),
  };
  extraFiles.push({
    name: 'Metadata/barocss_manufacturing.json',
    data: enc.encode(JSON.stringify(manifest, null, 2)),
    deflate: true,
  });

  const model: ThreeMfModel = {
    title,
    unit: 'mm',
    objects,
    items,
    extraFiles,
    ...(options.uuid ? { uuid: options.uuid } : {}),
    ...(options.date ? { date: options.date } : {}),
    ...(options.thumbnail ? { thumbnail: options.thumbnail } : {}),
  };

  const written = await write3mf(model);
  if ('error' in written) {
    return { ok: false, error: written.error, diagnostics: evaluated.diagnostics };
  }

  return {
    ok: true,
    bytes: written.bytes,
    stats: written.stats,
    setupId: setup?.id ?? null,
    setupMode: setup?.mode ?? null,
    bridges: bridgeMeshes,
    modifiers: threeMfModifiers,
    callouts: evaluated.callouts,
    diagnostics: evaluated.diagnostics,
  };
}

/**
 * Exports a binary STL copy with active FDM 1-layer sacrificial bridges synthesized into the export-only
 * mesh copy (exact `layerHeightMM` thickness). Never mutates the source B-Rep or `BodyResult.mesh`.
 */
export function exportManufacturingStl(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: ExportManufacturingStlOptions = {},
): ExportManufacturingStlResult | { readonly ok: false; readonly error: string; readonly diagnostics: readonly ManufacturingDiagnostic[] } {
  const targetBodies = options.bodyKey ? bodies.filter(b => b.key === options.bodyKey) : bodies;
  if (!targetBodies.length) {
    return { ok: false, error: 'exportManufacturingStl found no matching body to export.', diagnostics: [] };
  }

  const brepEntries = safePartBrepsList(doc);
  const brepByKey = new Map(brepEntries.map(e => [e.key, e.brep]));
  const evaluated = evaluateManufacturingSetup(doc, targetBodies, {
    setupId: options.setupId,
    bridgeSegments: options.bridgeSegments,
    breps: brepEntries,
  });

  const quality = options.quality ?? 'fine';
  const basePosChunks: Float32Array[] = [];
  const baseIdxChunks: Uint32Array[] = [];
  let totalPos = 0;
  let totalIdx = 0;
  let vOffset = 0;

  for (const body of targetBodies) {
    const bodyBrep = brepByKey.get(body.key);
    let rawPos: ArrayLike<number>;
    let rawIdx: ArrayLike<number>;
    if (bodyBrep) {
      const tess = tessellateBrepForSlicer(bodyBrep, quality);
      rawPos = tess.mesh.positions;
      rawIdx = tess.mesh.indices;
    } else {
      rawPos = body.mesh.positions;
      rawIdx = body.mesh.indices;
    }
    const checked = verifyAndOrientManifoldMesh(rawPos, rawIdx);
    const shifted = new Uint32Array(checked.indices.length);
    for (let i = 0; i < checked.indices.length; i++) shifted[i] = checked.indices[i] + vOffset;
    basePosChunks.push(checked.positions);
    baseIdxChunks.push(shifted);
    totalPos += checked.positions.length;
    totalIdx += checked.indices.length;
    vOffset += Math.floor(checked.positions.length / 3);
  }

  const mergedBasePos = new Float32Array(totalPos);
  const mergedBaseIdx = new Uint32Array(totalIdx);
  let pOff = 0;
  let iOff = 0;
  for (let c = 0; c < basePosChunks.length; c++) {
    mergedBasePos.set(basePosChunks[c], pOff);
    mergedBaseIdx.set(baseIdxChunks[c], iOff);
    pOff += basePosChunks[c].length;
    iOff += baseIdxChunks[c].length;
  }

  const synth = synthesizeSacrificialBridgesIntoMesh(
    mergedBasePos,
    mergedBaseIdx,
    evaluated.activeBridges,
    { segments: options.bridgeSegments },
  );

  const label = options.name ?? evaluated.setup?.name ?? targetBodies[0].key ?? 'manufacturing';
  const bytes = encodeBinaryStl(synth.positions, synth.indices, `barocss mfg ${label}`);

  return {
    ok: true,
    bytes,
    setupId: evaluated.setup?.id ?? null,
    baseTriangleCount: synth.baseTriangleCount,
    addedBridgeTriangles: synth.addedTriangleCount,
    totalTriangleCount: synth.baseTriangleCount + synth.addedTriangleCount,
    bridges: synth.bridges,
    diagnostics: evaluated.diagnostics,
  };
}

/**
 * Exports layered laser engraving / kerf modifier overlays & kerf callouts as a clean 2D XY SVG overlay
 * + structured layer manifest for laser/waterjet fabrication workflows (#3901).
 */
export function exportManufacturingLaserOverlay(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: { readonly setupId?: string } = {},
): ExportManufacturingLaserOverlayResult {
  const evaluated = evaluateManufacturingSetup(doc, bodies, { setupId: options.setupId });
  const setup = evaluated.setup;
  const kerfMM = setup?.kerfMM !== undefined && Number.isFinite(setup.kerfMM) && setup.kerfMM >= 0 ? setup.kerfMM : 0;

  const laserMods = evaluated.modifiers.filter(
    m => m.kind === 'laser-engrave' || m.kind === 'laser-kerf',
  );
  const regions: LaserOverlayRegion[] = [];
  const layerSet = new Set<string>();

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const mod of laserMods) {
    let rMinX = Infinity;
    let rMinY = Infinity;
    let rMaxX = -Infinity;
    let rMaxY = -Infinity;
    for (let i = 0; i < mod.positions.length; i += 3) {
      const x = mod.positions[i];
      const y = mod.positions[i + 1];
      if (x < rMinX) rMinX = x;
      if (x > rMaxX) rMaxX = x;
      if (y < rMinY) rMinY = y;
      if (y > rMaxY) rMaxY = y;
    }
    if (!Number.isFinite(rMinX)) continue;
    if (rMinX < minX) minX = rMinX;
    if (rMinY < minY) minY = rMinY;
    if (rMaxX > maxX) maxX = rMaxX;
    if (rMaxY > maxY) maxY = rMaxY;
    const layer = mod.modifier.laserLayer?.trim() || (mod.kind === 'laser-engrave' ? 'ENGRAVE' : 'KERF');
    layerSet.add(layer);
    regions.push({
      id: mod.id,
      kind: mod.kind as 'laser-engrave' | 'laser-kerf',
      layer,
      minX: rMinX,
      minY: rMinY,
      maxX: rMaxX,
      maxY: rMaxY,
      ...(mod.modifier.kerfMM !== undefined ? { kerfMM: mod.modifier.kerfMM } : {}),
      ...(mod.modifier.laserPowerPct !== undefined ? { laserPowerPct: mod.modifier.laserPowerPct } : {}),
    });
  }

  const kerfCallouts = evaluated.callouts.filter(c => c.resolved && c.callout.kind === 'kerf');
  const vbMinX = Number.isFinite(minX) ? minX - 2 : 0;
  const vbMinY = Number.isFinite(minY) ? minY - 2 : 0;
  const vbW = Number.isFinite(maxX) ? Math.max(10, maxX - minX + 4) : 100;
  const vbH = Number.isFinite(maxY) ? Math.max(10, maxY - minY + 4) : 100;

  const byLayer = new Map<string, LaserOverlayRegion[]>();
  for (const r of regions) {
    const arr = byLayer.get(r.layer) ?? [];
    arr.push(r);
    byLayer.set(r.layer, arr);
  }

  const svgParts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbMinX.toFixed(3)} ${vbMinY.toFixed(3)} ${vbW.toFixed(3)} ${vbH.toFixed(3)}" width="${vbW.toFixed(3)}mm" height="${vbH.toFixed(3)}mm">`,
  ];
  for (const [layer, items] of byLayer.entries()) {
    svgParts.push(`  <g id="${escXml(layer)}" data-layer="${escXml(layer)}">`);
    for (const r of items) {
      const stroke = r.kind === 'laser-engrave' ? '#EC4899' : '#06B6D4';
      svgParts.push(
        `    <rect id="${escXml(r.id)}" x="${r.minX.toFixed(4)}" y="${r.minY.toFixed(4)}" width="${(r.maxX - r.minX).toFixed(4)}" height="${(r.maxY - r.minY).toFixed(4)}" fill="none" stroke="${stroke}" stroke-width="0.15"/>`,
      );
    }
    svgParts.push('  </g>');
  }
  svgParts.push('</svg>');

  return {
    setupId: setup?.id ?? null,
    kerfMM,
    layers: [...layerSet],
    regions,
    kerfCallouts,
    svg: svgParts.join('\n'),
    diagnostics: evaluated.diagnostics,
  };
}
