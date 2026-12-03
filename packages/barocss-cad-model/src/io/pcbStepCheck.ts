/**
 * KiCad PCB STEP reference verification & manifest checker (`@barocss/cad-model/io/pcbStepCheck`).
 *
 * Compares an imported STEP assembly (or `.bcad` reopened from it) against an optional board manifest:
 * - Without a manifest, never infers completeness from STEP alone: marks missing-component / DNP status `'unknown'` ('미확인').
 * - With a manifest, verifies units, origin/axes, board outline & thickness, asymmetric mounting holes,
 *   component world bounds/sizes/volumes, shared-definition reuse, and distinguishes intentionally DNP
 *   components from populated components whose STEP 3D model is missing.
 */
import type { PartInstance, StudioDoc } from '../doc/types';
import { boundsOf } from '../engine/bounds';
import { placedBase, placedDoc } from '../engine/placedDoc';
import { evaluateDoc, evaluatePlaced, type BodyResult } from '../engine/evaluate';
import { bodiesWithin } from '../engine/occurrences';
import { placementOf } from '../engine/placement';

export interface PcbStepBoundsMM {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export interface PcbStepMountingHoleExpectation {
  readonly id: string;
  readonly centerMM: readonly [number, number];
  readonly diameterMM: number;
  readonly toleranceMM?: number;
}

export interface PcbStepComponentExpectation {
  readonly refdes: string;
  readonly role?: string;
  readonly productId?: string;
  readonly modelProvenance?: string;
  readonly side: 'top' | 'bottom';
  readonly populated: boolean;
  readonly dnp: boolean;
  readonly positionBoardMM: readonly [number, number, number];
  readonly yawDeg: number;
  readonly expectedSizeMM?: readonly [number, number, number];
  readonly expectedWorldBoundsMM?: PcbStepBoundsMM;
  readonly expectedVolumeMM3?: number;
  readonly toleranceMM?: number;
}

export interface PcbStepExportSettings {
  readonly variant: string;
  readonly origin: string;
  readonly units: 'mm';
  readonly dnpFilter: 'exclude-dnp' | 'include-dnp';
  readonly substModels: string;
  readonly includeBoardBody: boolean;
  readonly includeComponents: boolean;
}

export interface PcbStepManifest {
  readonly version: 1;
  readonly specimen: {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
    readonly kicadVersion?: string;
    readonly exportSettings: PcbStepExportSettings;
    readonly provenance?: {
      readonly sourceLicense: string;
      readonly syntheticModelsProvenance: readonly string[];
      readonly inputSpecSha256?: string;
    };
  };
  readonly board: {
    readonly id?: string;
    readonly name: string;
    readonly productId?: string;
    readonly thicknessMM: number;
    readonly boundsMM: PcbStepBoundsMM;
    readonly expectedVolumeMM3?: number;
    readonly toleranceMM?: number;
    readonly mountingHoles: readonly PcbStepMountingHoleExpectation[];
  };
  readonly components: readonly PcbStepComponentExpectation[];
}

export interface ExtractedCircularBore {
  readonly centerMM: readonly [number, number];
  readonly diameterMM: number;
  readonly radiusMM: number;
  readonly faceCount: number;
}

export interface InspectedStepOccurrence {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly partId?: string;
  readonly partSource?: string;
  readonly productIds: readonly string[];
  readonly bodyCount: number;
  readonly worldBoundsMM: PcbStepBoundsMM | null;
  readonly sizeMM: readonly [number, number, number] | null;
  readonly volumeMM3: number | null;
  readonly bores: readonly ExtractedCircularBore[];
  readonly sharesDefinitionWithIds: readonly string[];
}

export interface MountingHoleCheckResult {
  readonly id: string;
  readonly expectedCenterMM: readonly [number, number];
  readonly expectedDiameterMM: number;
  readonly matched: boolean;
  readonly actualCenterMM?: readonly [number, number];
  readonly actualDiameterMM?: number;
  readonly centerErrorMM?: number;
  readonly diameterErrorMM?: number;
}

export interface FlipDiagnostics {
  readonly xFlipDetected: boolean;
  readonly yFlipDetected: boolean;
  readonly rot180Detected: boolean;
  readonly zFlipDetected: boolean;
  readonly anyFlipDetected: boolean;
}

export type PcbComponentVerificationStatus =
  | 'matched'
  | 'mismatch'
  | 'missing_step_model'
  | 'dnp_omitted'
  | 'dnp_unexpectedly_present';

export interface ComponentCheckResult {
  readonly refdes: string;
  readonly role?: string;
  readonly productId?: string;
  readonly side: 'top' | 'bottom';
  readonly populated: boolean;
  readonly dnp: boolean;
  readonly status: PcbComponentVerificationStatus;
  readonly ok: boolean;
  readonly reason: string;
  readonly occurrencePath?: string;
  readonly actualWorldBoundsMM?: PcbStepBoundsMM | null;
  readonly actualSizeMM?: readonly [number, number, number] | null;
  readonly actualVolumeMM3?: number | null;
  readonly issues: readonly string[];
}

export interface SharedDefinitionGroupCheck {
  readonly productId: string;
  readonly refdesList: readonly string[];
  readonly definitionSharedInDoc: boolean;
  readonly distinctWorldBoundsVerified: boolean;
}

export type PcbStepCompletenessStatus = 'verified' | 'incomplete' | 'unknown';

export interface PcbStepVerificationReport {
  readonly completenessStatus: PcbStepCompletenessStatus;
  readonly completenessLabel: 'Verified' | 'Incomplete' | 'Unknown (미확인)';
  readonly units: string;
  readonly unitsOk: boolean;
  readonly manifestApplied: boolean;
  readonly specimen?: PcbStepManifest['specimen'];
  readonly assemblyBoundsMM: PcbStepBoundsMM | null;
  readonly totalVolumeMM3: number | null;
  readonly occurrenceCount: number;
  readonly occurrences: readonly InspectedStepOccurrence[];
  readonly boardCheck?: {
    readonly ok: boolean;
    readonly identifiedPath?: string;
    readonly identifiedName?: string;
    readonly actualBoundsMM?: PcbStepBoundsMM | null;
    readonly actualSizeMM?: readonly [number, number, number] | null;
    readonly actualThicknessMM?: number | null;
    readonly actualVolumeMM3?: number | null;
    readonly holes: readonly MountingHoleCheckResult[];
    readonly extraBoresCount: number;
    readonly flipDiagnostics: FlipDiagnostics;
    readonly issues: readonly string[];
  };
  readonly components?: readonly ComponentCheckResult[];
  readonly sharedDefinitionGroups?: readonly SharedDefinitionGroupCheck[];
  readonly unexpectedOccurrences?: readonly string[];
  readonly unknownReasons: readonly string[];
  readonly summary: {
    readonly populatedExpected: number;
    readonly matched: number;
    readonly mismatched: number;
    readonly missingStepModels: number;
    readonly dnpOmitted: number;
    readonly dnpUnexpected: number;
    readonly holesMatched: number;
    readonly holesExpected: number;
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

const isFiniteNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

function readVec2(v: unknown, label: string): [number, number] {
  if (!Array.isArray(v) || v.length !== 2 || !isFiniteNum(v[0]) || !isFiniteNum(v[1])) {
    throw new Error(`PCB STEP manifest: ${label} must be a finite [x, y] pair`);
  }
  return [v[0], v[1]];
}

function readVec3(v: unknown, label: string): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3 || !isFiniteNum(v[0]) || !isFiniteNum(v[1]) || !isFiniteNum(v[2])) {
    throw new Error(`PCB STEP manifest: ${label} must be a finite [x, y, z] triple`);
  }
  return [v[0], v[1], v[2]];
}

function readBounds(v: unknown, label: string): PcbStepBoundsMM {
  if (!isRecord(v)) throw new Error(`PCB STEP manifest: ${label} must be an object with min/max`);
  const min = readVec3(v.min, `${label}.min`);
  const max = readVec3(v.max, `${label}.max`);
  for (let i = 0; i < 3; i++) {
    if (min[i] > max[i]) throw new Error(`PCB STEP manifest: ${label}.min[${i}] exceeds max[${i}]`);
  }
  return { min, max };
}

/** Parse and validate a version-1 PCB STEP reference manifest JSON string or object. */
export function parsePcbStepManifest(input: string | unknown): PcbStepManifest {
  const raw: unknown = typeof input === 'string'
    ? (() => {
        try { return JSON.parse(input); }
        catch (err) { throw new Error(`PCB STEP manifest is not valid JSON: ${err instanceof Error ? err.message : String(err)}`); }
      })()
    : input;
  if (!isRecord(raw) || raw.version !== 1) {
    throw new Error('PCB STEP manifest: expected { version: 1, ... }');
  }
  if (!isRecord(raw.specimen) || typeof raw.specimen.id !== 'string' || !raw.specimen.id.trim()
    || typeof raw.specimen.name !== 'string' || !raw.specimen.name.trim()) {
    throw new Error('PCB STEP manifest: specimen.id and specimen.name are required');
  }
  const exp = raw.specimen.exportSettings;
  if (!isRecord(exp) || exp.units !== 'mm' || typeof exp.variant !== 'string' || typeof exp.origin !== 'string'
    || (exp.dnpFilter !== 'exclude-dnp' && exp.dnpFilter !== 'include-dnp')
    || typeof exp.substModels !== 'string') {
    throw new Error('PCB STEP manifest: specimen.exportSettings must declare variant, origin, units="mm", dnpFilter, and substModels');
  }
  if (!isRecord(raw.board) || typeof raw.board.name !== 'string' || !raw.board.name.trim()
    || !isFiniteNum(raw.board.thicknessMM) || raw.board.thicknessMM <= 0) {
    throw new Error('PCB STEP manifest: board.name and positive board.thicknessMM are required');
  }
  const boardBounds = readBounds(raw.board.boundsMM, 'board.boundsMM');
  if (!Array.isArray(raw.board.mountingHoles)) {
    throw new Error('PCB STEP manifest: board.mountingHoles must be an array');
  }
  const mountingHoles: PcbStepMountingHoleExpectation[] = raw.board.mountingHoles.map((h, i) => {
    if (!isRecord(h) || typeof h.id !== 'string' || !h.id.trim() || !isFiniteNum(h.diameterMM) || h.diameterMM <= 0) {
      throw new Error(`PCB STEP manifest: board.mountingHoles[${i}] requires id and positive diameterMM`);
    }
    return {
      id: h.id.trim(),
      centerMM: readVec2(h.centerMM, `board.mountingHoles[${i}].centerMM`),
      diameterMM: h.diameterMM,
      ...(isFiniteNum(h.toleranceMM) && h.toleranceMM > 0 ? { toleranceMM: h.toleranceMM } : {}),
    };
  });
  if (!Array.isArray(raw.components)) {
    throw new Error('PCB STEP manifest: components must be an array');
  }
  const components: PcbStepComponentExpectation[] = raw.components.map((c, i) => {
    if (!isRecord(c) || typeof c.refdes !== 'string' || !c.refdes.trim()) {
      throw new Error(`PCB STEP manifest: components[${i}].refdes is required`);
    }
    if (c.side !== 'top' && c.side !== 'bottom') {
      throw new Error(`PCB STEP manifest: components[${i}].side must be "top" or "bottom"`);
    }
    if (typeof c.populated !== 'boolean' || typeof c.dnp !== 'boolean') {
      throw new Error(`PCB STEP manifest: components[${i}] requires boolean populated and dnp flags`);
    }
    if (c.populated && c.dnp) {
      throw new Error(`PCB STEP manifest: component ${c.refdes} cannot be both populated and DNP`);
    }
    if (!isFiniteNum(c.yawDeg)) {
      throw new Error(`PCB STEP manifest: components[${i}].yawDeg must be a finite number`);
    }
    return {
      refdes: c.refdes.trim(),
      ...(typeof c.role === 'string' && c.role.trim() ? { role: c.role.trim() } : {}),
      ...(typeof c.productId === 'string' && c.productId.trim() ? { productId: c.productId.trim() } : {}),
      ...(typeof c.modelProvenance === 'string' && c.modelProvenance.trim() ? { modelProvenance: c.modelProvenance.trim() } : {}),
      side: c.side,
      populated: c.populated,
      dnp: c.dnp,
      positionBoardMM: readVec3(c.positionBoardMM, `components[${i}].positionBoardMM`),
      yawDeg: c.yawDeg,
      ...(c.expectedSizeMM !== undefined ? { expectedSizeMM: readVec3(c.expectedSizeMM, `components[${i}].expectedSizeMM`) } : {}),
      ...(c.expectedWorldBoundsMM !== undefined ? { expectedWorldBoundsMM: readBounds(c.expectedWorldBoundsMM, `components[${i}].expectedWorldBoundsMM`) } : {}),
      ...(isFiniteNum(c.expectedVolumeMM3) && c.expectedVolumeMM3 > 0 ? { expectedVolumeMM3: c.expectedVolumeMM3 } : {}),
      ...(isFiniteNum(c.toleranceMM) && c.toleranceMM > 0 ? { toleranceMM: c.toleranceMM } : {}),
    };
  });
  const specimen: PcbStepManifest['specimen'] = {
    id: raw.specimen.id.trim(),
    name: raw.specimen.name.trim(),
    ...(typeof raw.specimen.description === 'string' && raw.specimen.description.trim()
      ? { description: raw.specimen.description.trim() }
      : {}),
    ...(typeof raw.specimen.kicadVersion === 'string' && raw.specimen.kicadVersion.trim()
      ? { kicadVersion: raw.specimen.kicadVersion.trim() }
      : {}),
    exportSettings: {
      variant: exp.variant,
      origin: exp.origin,
      units: 'mm',
      dnpFilter: exp.dnpFilter,
      substModels: exp.substModels,
      includeBoardBody: typeof exp.includeBoardBody === 'boolean' ? exp.includeBoardBody : true,
      includeComponents: typeof exp.includeComponents === 'boolean' ? exp.includeComponents : true,
    },
    ...(isRecord(raw.specimen.provenance) && typeof raw.specimen.provenance.sourceLicense === 'string'
      ? {
          provenance: {
            sourceLicense: raw.specimen.provenance.sourceLicense,
            syntheticModelsProvenance: Array.isArray(raw.specimen.provenance.syntheticModelsProvenance)
              ? raw.specimen.provenance.syntheticModelsProvenance.filter((s): s is string => typeof s === 'string')
              : [],
            ...(typeof raw.specimen.provenance.inputSpecSha256 === 'string'
              ? { inputSpecSha256: raw.specimen.provenance.inputSpecSha256 }
              : {}),
          },
        }
      : {}),
  };
  const board: PcbStepManifest['board'] = {
    ...(typeof raw.board.id === 'string' && raw.board.id.trim() ? { id: raw.board.id.trim() } : {}),
    name: raw.board.name.trim(),
    ...(typeof raw.board.productId === 'string' && raw.board.productId.trim() ? { productId: raw.board.productId.trim() } : {}),
    thicknessMM: raw.board.thicknessMM,
    boundsMM: boardBounds,
    ...(isFiniteNum(raw.board.expectedVolumeMM3) && raw.board.expectedVolumeMM3 > 0
      ? { expectedVolumeMM3: raw.board.expectedVolumeMM3 }
      : {}),
    ...(isFiniteNum(raw.board.toleranceMM) && raw.board.toleranceMM > 0 ? { toleranceMM: raw.board.toleranceMM } : {}),
    mountingHoles,
  };
  return {
    version: 1,
    specimen,
    board,
    components,
  };
}

/** Whether a StudioDoc contains an imported STEP assembly (directly opened `.step` or saved/reopened `.bcad`). */
export function hasImportedStepAssembly(doc: StudioDoc): boolean {
  if (!doc.instances?.length) return false;
  const visit = (d: StudioDoc): boolean =>
    (d.nodes ?? []).some(n => n.kind === 'import') || (d.instances ?? []).some(inst => visit(inst.doc));
  return (doc.instances ?? []).some(inst => visit(inst.doc));
}

function collectProductIds(inst: PartInstance): string[] {
  const ids = new Set<string>();
  const add = (s?: string) => {
    const t = s?.trim();
    if (t) ids.add(t);
  };
  add(inst.part?.id);
  add(inst.part?.source);
  for (const child of inst.doc.instances ?? []) {
    if (child.hidden) continue;
    add(child.part?.id);
    add(child.part?.source);
    add(child.name);
  }
  return [...ids];
}

function leafPartDoc(inst: PartInstance): StudioDoc {
  let cur = inst.doc;
  while (cur.nodes.length === 0 && cur.instances?.length === 1) {
    cur = cur.instances[0].doc;
  }
  return cur;
}

function unionBounds(list: readonly (PcbStepBoundsMM | null)[]): PcbStepBoundsMM | null {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let any = false;
  for (const b of list) {
    if (!b) continue;
    any = true;
    for (let k = 0; k < 3; k++) {
      if (b.min[k] < min[k]) min[k] = b.min[k];
      if (b.max[k] > max[k]) max[k] = b.max[k];
    }
  }
  return any ? { min, max } : null;
}

function sizeOfBounds(b: PcbStepBoundsMM | null): [number, number, number] | null {
  if (!b) return null;
  return [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
}

function sumBodyVolume(bodies: readonly BodyResult[]): number | null {
  if (!bodies.length) return null;
  let total = 0;
  for (const b of bodies) {
    if (typeof b.volume !== 'number' || !Number.isFinite(b.volume)) return null;
    total += b.volume;
  }
  return total;
}

function isCylinderFaceDirection(
  mesh: BodyResult['mesh'],
  face: BodyResult['mesh']['faces'][number],
  center: readonly [number, number, number],
  radius: number,
  direction: 'inward' | 'outward',
): boolean {
  const wantOut = direction === 'outward';
  if (face.exact?.kind === 'cylinder' && face.exact.out !== undefined) {
    return wantOut ? face.exact.out === 1 : face.exact.out === -1;
  }
  if (!wantOut && face.nativeBoreDiameter !== undefined) return true;
  // Merged 360° bores/bosses have their centroid on the axis, so inspect wall vertex normals vs radial offset.
  const { positions, normals, faceOfVertex } = mesh;
  let radialSum = 0;
  let count = 0;
  const minR = Math.max(1e-4, 0.1 * radius);
  for (let v = 0; v < faceOfVertex.length; v++) {
    if (faceOfVertex[v] !== face.index) continue;
    const rx = positions[v * 3] - center[0];
    const ry = positions[v * 3 + 1] - center[1];
    if (Math.hypot(rx, ry) < minR) continue;
    radialSum += rx * normals[v * 3] + ry * normals[v * 3 + 1];
    count++;
  }
  if (count > 0) {
    const avg = radialSum / count;
    return wantOut ? avg > 1e-6 : avg < -1e-6;
  }
  const rx = face.centroid[0] - center[0];
  const ry = face.centroid[1] - center[1];
  if (Math.hypot(rx, ry) <= 1e-4) return false;
  const dot = rx * face.normal[0] + ry * face.normal[1];
  return wantOut ? dot > 1e-6 : dot < -1e-6;
}

function extractVerticalCircularCylinders(
  bodies: readonly BodyResult[],
  direction: 'inward' | 'outward',
  mergeTolMM = 1e-3,
): ExtractedCircularBore[] {
  const clusters: { sx: number; sy: number; sr: number; count: number; cx: number; cy: number; r: number }[] = [];
  for (const body of bodies) {
    for (const face of body.mesh.faces) {
      const ex = face.exact;
      if (!ex || ex.kind !== 'cylinder') continue;
      if (Math.abs(ex.a[2]) < 0.999) continue;
      if (!isCylinderFaceDirection(body.mesh, face, ex.c, ex.r, direction)) continue;
      const cx = ex.c[0];
      const cy = ex.c[1];
      const r = ex.r;
      const existing = clusters.find(
        c => Math.hypot(c.cx - cx, c.cy - cy) <= mergeTolMM && Math.abs(c.r - r) <= mergeTolMM,
      );
      if (existing) {
        existing.sx += cx;
        existing.sy += cy;
        existing.sr += r;
        existing.count++;
        existing.cx = existing.sx / existing.count;
        existing.cy = existing.sy / existing.count;
        existing.r = existing.sr / existing.count;
      } else {
        clusters.push({ sx: cx, sy: cy, sr: r, count: 1, cx, cy, r });
      }
    }
  }
  return clusters
    .map(c => ({
      centerMM: [c.cx, c.cy] as const,
      diameterMM: 2 * c.r,
      radiusMM: c.r,
      faceCount: c.count,
    }))
    .sort((a, b) => a.centerMM[0] - b.centerMM[0] || a.centerMM[1] - b.centerMM[1]);
}

/**
 * Extract vertical internal circular cylindrical bores (mounting holes / through-holes)
 * from evaluated world-space `BodyResult`s.
 */
export function extractVerticalCircularBores(bodies: readonly BodyResult[], mergeTolMM = 1e-3): ExtractedCircularBore[] {
  return extractVerticalCircularCylinders(bodies, 'inward', mergeTolMM);
}

/**
 * Extract vertical external circular cylindrical bosses (standoffs / mounting posts)
 * from evaluated world-space `BodyResult`s.
 */
export function extractVerticalCircularBosses(bodies: readonly BodyResult[], mergeTolMM = 1e-3): ExtractedCircularBore[] {
  return extractVerticalCircularCylinders(bodies, 'outward', mergeTolMM);
}

export interface StepOccurrenceDetail {
  readonly occurrence: InspectedStepOccurrence;
  readonly bodies: readonly BodyResult[];
  readonly topInstanceId?: string;
}

export function collectStepOccurrenceDetails(
  doc: StudioDoc,
  rootBodies: readonly BodyResult[],
  instanceBodies: ReadonlyMap<string, readonly BodyResult[]>,
  options: { readonly includeRootWithInstances?: boolean } = {},
): StepOccurrenceDetail[] {
  const instances = (doc.instances ?? []).filter(i => !i.hidden);
  const rawItems: {
    id: string;
    path: string;
    name: string;
    partId?: string;
    partSource?: string;
    productIds: string[];
    bodies: readonly BodyResult[];
    leafDoc: StudioDoc | null;
    topInstanceId?: string;
  }[] = [];

  if (instances.length === 0 && rootBodies.length > 0) {
    rawItems.push({
      id: 'root',
      path: 'root',
      name: doc.nodes.find(n => n.kind === 'import')?.name || 'root',
      productIds: [],
      bodies: rootBodies,
      leafDoc: doc,
    });
  } else {
    if (options.includeRootWithInstances && rootBodies.length > 0) {
      for (const b of rootBodies) {
        const refNode = b.ref?.node;
        const bodyMetaName = doc.bodies?.[b.key]?.name;
        const nodeName = refNode !== undefined && 'name' in (doc.nodes[refNode] ?? {})
          ? (doc.nodes[refNode] as { name?: string }).name
          : undefined;
        rawItems.push({
          id: b.key,
          path: `root/${b.key}`,
          name: bodyMetaName || nodeName || b.key,
          productIds: [],
          bodies: [b],
          leafDoc: doc,
        });
      }
    }
    for (const inst of instances) {
      const bodies = instanceBodies.get(inst.id) ?? [];
      const shownChildren = (inst.doc.instances ?? []).filter(c => !c.hidden);
      // If a top-level instance is a pure container holding >= 2 distinct child occurrences (e.g. a sub-assembly),
      // resolve each child individually via bodiesWithin when face-name attribution succeeds.
      if (inst.doc.nodes.length === 0 && shownChildren.length >= 2) {
        const faceNames = bodies.map(b => b.mesh.faces.map(f => f.name));
        let splitOk = true;
        const splitChildren: typeof rawItems = [];
        for (const child of shownChildren) {
          try {
            const idxs = bodiesWithin(inst.doc, faceNames, [child.id]);
            const childBodies = idxs.map(k => bodies[k]).filter(Boolean);
            splitChildren.push({
              id: child.id,
              path: `${inst.id}/${child.id}`,
              name: child.name || child.id,
              partId: child.part?.id,
              partSource: child.part?.source,
              productIds: collectProductIds(child),
              bodies: childBodies,
              leafDoc: leafPartDoc(child),
              topInstanceId: inst.id,
            });
          } catch {
            splitOk = false;
            break;
          }
        }
        if (splitOk) {
          rawItems.push(...splitChildren);
          continue;
        }
      }
      rawItems.push({
        id: inst.id,
        path: inst.id,
        name: inst.name || inst.id,
        partId: inst.part?.id,
        partSource: inst.part?.source,
        productIds: collectProductIds(inst),
        bodies,
        leafDoc: leafPartDoc(inst),
        topInstanceId: inst.id,
      });
    }
  }

  return rawItems.map(item => {
    const worldBounds = item.bodies.length ? boundsOf(item.bodies) : null;
    const shares = rawItems
      .filter(other => other.path !== item.path && item.leafDoc !== null && (
        other.leafDoc === item.leafDoc ||
        (item.partId && other.partId === item.partId)
      ))
      .map(other => other.path);
    return {
      occurrence: {
        id: item.id,
        path: item.path,
        name: item.name,
        ...(item.partId ? { partId: item.partId } : {}),
        ...(item.partSource ? { partSource: item.partSource } : {}),
        productIds: item.productIds,
        bodyCount: item.bodies.length,
        worldBoundsMM: worldBounds ? { min: [...worldBounds.min], max: [...worldBounds.max] } : null,
        sizeMM: sizeOfBounds(worldBounds),
        volumeMM3: sumBodyVolume(item.bodies),
        bores: extractVerticalCircularBores(item.bodies),
        sharesDefinitionWithIds: shares,
      },
      bodies: item.bodies,
      ...(item.topInstanceId ? { topInstanceId: item.topInstanceId } : {}),
    };
  });
}

export function collectStepOccurrences(
  doc: StudioDoc,
  rootBodies: readonly BodyResult[],
  instanceBodies: ReadonlyMap<string, readonly BodyResult[]>,
): InspectedStepOccurrence[] {
  return collectStepOccurrenceDetails(doc, rootBodies, instanceBodies).map(d => d.occurrence);
}

function matchBoardOccurrence(
  occurrences: readonly InspectedStepOccurrence[],
  board: PcbStepManifest['board'],
): InspectedStepOccurrence | undefined {
  const candidates = [board.id, board.name, board.productId]
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .map(s => s.trim().toLowerCase());
  const byName = occurrences.find(o => {
    const names = [o.id, o.name, o.partId, o.partSource, ...o.productIds]
      .filter((s): s is string => typeof s === 'string')
      .map(s => s.trim().toLowerCase());
    return candidates.some(c => names.includes(c));
  });
  if (byName) return byName;
  if (occurrences.length === 1 && occurrences[0].path === 'root') return occurrences[0];
  return undefined;
}

function matchComponentOccurrence(
  occurrences: readonly InspectedStepOccurrence[],
  refdes: string,
  boardPath?: string,
): InspectedStepOccurrence | undefined {
  const target = refdes.trim();
  return occurrences.find(
    o => o.path !== boardPath && (o.name.trim() === target || o.id.trim() === target),
  );
}

function matchHolesUnderTransform(
  expected: readonly PcbStepMountingHoleExpectation[],
  actual: readonly ExtractedCircularBore[],
  transform: (pt: readonly [number, number]) => readonly [number, number],
  defaultTol: number,
): boolean {
  if (!expected.length || actual.length < expected.length) return false;
  const used = new Set<number>();
  for (const h of expected) {
    const tol = h.toleranceMM ?? defaultTol;
    const target = transform(h.centerMM);
    const idx = actual.findIndex(
      (b, i) => !used.has(i) &&
        Math.hypot(b.centerMM[0] - target[0], b.centerMM[1] - target[1]) <= tol &&
        Math.abs(b.diameterMM - h.diameterMM) <= tol,
    );
    if (idx < 0) return false;
    used.add(idx);
  }
  return true;
}

/**
 * Verify a STEP-imported (or `.bcad` reopened) `StudioDoc` against an optional `PcbStepManifest`
 * using already-evaluated `BodyResult`s from Studio or headless evaluation.
 */
export function verifyPcbStepAssembly(
  doc: StudioDoc,
  evaluated: {
    readonly rootBodies?: readonly BodyResult[];
    readonly instanceBodies?: ReadonlyMap<string, readonly BodyResult[]>;
  },
  manifest?: PcbStepManifest | null,
): PcbStepVerificationReport {
  const rootBodies = evaluated.rootBodies ?? [];
  const instanceBodies = evaluated.instanceBodies ?? new Map<string, readonly BodyResult[]>();
  const occurrences = collectStepOccurrences(doc, rootBodies, instanceBodies);
  const assemblyBoundsMM = unionBounds(occurrences.map(o => o.worldBoundsMM));
  const volumes = occurrences.map(o => o.volumeMM3);
  const totalVolumeMM3 = volumes.length > 0 && volumes.every((v): v is number => v !== null)
    ? volumes.reduce((s, v) => s + v, 0)
    : null;
  const units = doc.units ?? 'mm';
  const unitsOk = units === 'mm' && (!manifest || manifest.specimen.exportSettings.units === 'mm');

  if (!manifest) {
    return {
      completenessStatus: 'unknown',
      completenessLabel: 'Unknown (미확인)',
      units,
      unitsOk,
      manifestApplied: false,
      assemblyBoundsMM,
      totalVolumeMM3,
      occurrenceCount: occurrences.length,
      occurrences,
      unknownReasons: [
        'STEP itself does not carry DNP flags or missing 3D component model records. Compare against a board manifest to verify completeness.',
      ],
      summary: {
        populatedExpected: 0,
        matched: 0,
        mismatched: 0,
        missingStepModels: 0,
        dnpOmitted: 0,
        dnpUnexpected: 0,
        holesMatched: 0,
        holesExpected: 0,
      },
    };
  }

  const boardTol = manifest.board.toleranceMM ?? 0.02;
  const boardOcc = matchBoardOccurrence(occurrences, manifest.board);
  const boardIssues: string[] = [];
  let holes: MountingHoleCheckResult[] = [];
  let extraBoresCount = 0;
  let xFlipDetected = false;
  let yFlipDetected = false;
  let rot180Detected = false;
  let zFlipDetected = false;

  const expBoardBounds = manifest.board.boundsMM;
  if (!boardOcc) {
    boardIssues.push(`Board "${manifest.board.name}" was not identified in the STEP assembly.`);
    holes = manifest.board.mountingHoles.map(h => ({
      id: h.id,
      expectedCenterMM: h.centerMM,
      expectedDiameterMM: h.diameterMM,
      matched: false,
    }));
  } else {
    const ab = boardOcc.worldBoundsMM;
    const asz = boardOcc.sizeMM;
    if (!ab || !asz) {
      boardIssues.push(`Board "${boardOcc.name}" has no evaluated solid geometry.`);
    } else {
      for (const [k, axis] of [[0, 'X'], [1, 'Y'], [2, 'Z']] as const) {
        if (Math.abs(ab.min[k] - expBoardBounds.min[k]) > boardTol) {
          boardIssues.push(`Board ${axis} min ${ab.min[k].toFixed(3)} mm != expected ${expBoardBounds.min[k].toFixed(3)} mm`);
        }
        if (Math.abs(ab.max[k] - expBoardBounds.max[k]) > boardTol) {
          boardIssues.push(`Board ${axis} max ${ab.max[k].toFixed(3)} mm != expected ${expBoardBounds.max[k].toFixed(3)} mm`);
        }
      }
      if (Math.abs(asz[2] - manifest.board.thicknessMM) > boardTol) {
        boardIssues.push(`Board thickness ${asz[2].toFixed(3)} mm != expected ${manifest.board.thicknessMM.toFixed(3)} mm`);
      }
      if (manifest.board.expectedVolumeMM3 !== undefined && boardOcc.volumeMM3 !== null) {
        const volTol = Math.max(1e-2, 1e-3 * manifest.board.expectedVolumeMM3);
        if (Math.abs(boardOcc.volumeMM3 - manifest.board.expectedVolumeMM3) > volTol) {
          boardIssues.push(`Board volume ${boardOcc.volumeMM3.toFixed(3)} mm³ != expected ${manifest.board.expectedVolumeMM3.toFixed(3)} mm³`);
        }
      }
    }

    const usedBoreIndices = new Set<number>();
    holes = manifest.board.mountingHoles.map(h => {
      const tol = h.toleranceMM ?? boardTol;
      let bestIdx = -1;
      let bestDist = Infinity;
      boardOcc.bores.forEach((b, idx) => {
        if (usedBoreIndices.has(idx)) return;
        const dist = Math.hypot(b.centerMM[0] - h.centerMM[0], b.centerMM[1] - h.centerMM[1]);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = idx;
        }
      });
      if (bestIdx >= 0) {
        const bore = boardOcc.bores[bestIdx];
        const dErr = Math.abs(bore.diameterMM - h.diameterMM);
        if (bestDist <= tol && dErr <= tol) {
          usedBoreIndices.add(bestIdx);
          return {
            id: h.id,
            expectedCenterMM: h.centerMM,
            expectedDiameterMM: h.diameterMM,
            matched: true,
            actualCenterMM: bore.centerMM,
            actualDiameterMM: bore.diameterMM,
            centerErrorMM: bestDist,
            diameterErrorMM: dErr,
          };
        }
      }
      return {
        id: h.id,
        expectedCenterMM: h.centerMM,
        expectedDiameterMM: h.diameterMM,
        matched: false,
      };
    });
    extraBoresCount = Math.max(0, boardOcc.bores.length - holes.filter(h => h.matched).length);
    const missingHoles = holes.filter(h => !h.matched);
    if (missingHoles.length > 0) {
      const sumX = expBoardBounds.min[0] + expBoardBounds.max[0];
      const sumY = expBoardBounds.min[1] + expBoardBounds.max[1];
      xFlipDetected = matchHolesUnderTransform(manifest.board.mountingHoles, boardOcc.bores, ([x, y]) => [sumX - x, y], boardTol);
      yFlipDetected = matchHolesUnderTransform(manifest.board.mountingHoles, boardOcc.bores, ([x, y]) => [x, sumY - y], boardTol);
      rot180Detected = matchHolesUnderTransform(manifest.board.mountingHoles, boardOcc.bores, ([x, y]) => [sumX - x, sumY - y], boardTol);
      const flipNote = xFlipDetected
        ? ' (X-axis inversion detected from asymmetric hole pattern)'
        : yFlipDetected
          ? ' (Y-axis inversion detected from asymmetric hole pattern)'
          : rot180Detected
            ? ' (180° XY rotation detected from asymmetric hole pattern)'
            : '';
      boardIssues.push(`Mounting holes unmatched: ${missingHoles.map(h => h.id).join(', ')}${flipNote}`);
    }
  }

  const boardMinZ = boardOcc?.worldBoundsMM?.min[2] ?? expBoardBounds.min[2];
  const boardMaxZ = boardOcc?.worldBoundsMM?.max[2] ?? expBoardBounds.max[2];

  const componentChecks: ComponentCheckResult[] = [];
  const matchedOccPaths = new Set<string>(boardOcc ? [boardOcc.path] : []);
  const occByRefdes = new Map<string, InspectedStepOccurrence>();

  for (const exp of manifest.components) {
    const occ = matchComponentOccurrence(occurrences, exp.refdes, boardOcc?.path);
    if (occ) {
      matchedOccPaths.add(occ.path);
      occByRefdes.set(exp.refdes, occ);
    }

    if (exp.dnp || !exp.populated) {
      if (!occ) {
        componentChecks.push({
          refdes: exp.refdes,
          role: exp.role,
          productId: exp.productId,
          side: exp.side,
          populated: false,
          dnp: true,
          status: 'dnp_omitted',
          ok: true,
          reason: 'Intentionally unpopulated (DNP) — expected omitted from STEP',
          issues: [],
        });
      } else {
        componentChecks.push({
          refdes: exp.refdes,
          role: exp.role,
          productId: exp.productId,
          side: exp.side,
          populated: false,
          dnp: true,
          status: 'dnp_unexpectedly_present',
          ok: false,
          reason: 'Marked DNP in manifest but present in STEP assembly',
          occurrencePath: occ.path,
          actualWorldBoundsMM: occ.worldBoundsMM,
          actualSizeMM: occ.sizeMM,
          actualVolumeMM3: occ.volumeMM3,
          issues: ['DNP component should have been filtered out by KiCad DNP export option'],
        });
      }
      continue;
    }

    if (!occ || occ.bodyCount === 0 || !occ.worldBoundsMM || !occ.sizeMM) {
      componentChecks.push({
        refdes: exp.refdes,
        role: exp.role,
        productId: exp.productId,
        side: exp.side,
        populated: true,
        dnp: false,
        status: 'missing_step_model',
        ok: false,
        reason: 'Populated component missing 3D STEP model in assembly',
        ...(occ ? { occurrencePath: occ.path } : {}),
        issues: ['Populated in BOM/manifest but absent (or empty) in STEP'],
      });
      continue;
    }

    const tol = exp.toleranceMM ?? 0.02;
    const issues: string[] = [];
    const ab = occ.worldBoundsMM;
    const asz = occ.sizeMM;

    if (exp.side === 'top') {
      if (ab.max[2] <= boardMinZ + tol) {
        zFlipDetected = true;
        issues.push(`Expected on top face (above Z=${boardMaxZ.toFixed(2)} mm), found Z=[${ab.min[2].toFixed(3)}, ${ab.max[2].toFixed(3)}] mm`);
      } else if (ab.max[2] <= boardMaxZ + tol) {
        issues.push(`Expected on top face (above Z=${boardMaxZ.toFixed(2)} mm), found max Z=${ab.max[2].toFixed(3)} mm`);
      }
    } else {
      if (ab.min[2] >= boardMaxZ - tol) {
        zFlipDetected = true;
        issues.push(`Expected on bottom face (below Z=${boardMinZ.toFixed(2)} mm), found Z=[${ab.min[2].toFixed(3)}, ${ab.max[2].toFixed(3)}] mm`);
      } else if (ab.min[2] >= boardMinZ - tol) {
        issues.push(`Expected on bottom face (below Z=${boardMinZ.toFixed(2)} mm), found min Z=${ab.min[2].toFixed(3)} mm`);
      }
    }

    if (exp.expectedWorldBoundsMM) {
      for (const [k, axis] of [[0, 'X'], [1, 'Y'], [2, 'Z']] as const) {
        if (Math.abs(ab.min[k] - exp.expectedWorldBoundsMM.min[k]) > tol) {
          issues.push(`${axis} min ${ab.min[k].toFixed(3)} != expected ${exp.expectedWorldBoundsMM.min[k].toFixed(3)}`);
        }
        if (Math.abs(ab.max[k] - exp.expectedWorldBoundsMM.max[k]) > tol) {
          issues.push(`${axis} max ${ab.max[k].toFixed(3)} != expected ${exp.expectedWorldBoundsMM.max[k].toFixed(3)}`);
        }
      }
    }
    if (exp.expectedSizeMM) {
      for (const [k, axis] of [[0, 'dX'], [1, 'dY'], [2, 'dZ']] as const) {
        if (Math.abs(asz[k] - exp.expectedSizeMM[k]) > tol) {
          issues.push(`Size ${axis} ${asz[k].toFixed(3)} != expected ${exp.expectedSizeMM[k].toFixed(3)}`);
        }
      }
    }
    if (exp.expectedVolumeMM3 !== undefined && occ.volumeMM3 !== null) {
      const volTol = Math.max(1e-3, 1e-3 * exp.expectedVolumeMM3);
      if (Math.abs(occ.volumeMM3 - exp.expectedVolumeMM3) > volTol) {
        issues.push(`Volume ${occ.volumeMM3.toFixed(3)} mm³ != expected ${exp.expectedVolumeMM3.toFixed(3)} mm³`);
      }
    }
    if (exp.productId && !occ.productIds.some(id => id.toLowerCase() === exp.productId!.toLowerCase())) {
      issues.push(`Product "${occ.productIds.join(', ') || occ.partId || 'none'}" != expected "${exp.productId}"`);
    }

    const ok = issues.length === 0;
    componentChecks.push({
      refdes: exp.refdes,
      role: exp.role,
      productId: exp.productId,
      side: exp.side,
      populated: true,
      dnp: false,
      status: ok ? 'matched' : 'mismatch',
      ok,
      reason: ok ? 'Pose, bounds, size, and volume verified' : issues.join('; '),
      occurrencePath: occ.path,
      actualWorldBoundsMM: ab,
      actualSizeMM: asz,
      actualVolumeMM3: occ.volumeMM3,
      issues,
    });
  }

  // Verify reused/shared product definitions across multiple populated components (e.g. K1 & K2).
  const byProduct = new Map<string, PcbStepComponentExpectation[]>();
  for (const c of manifest.components) {
    if (!c.populated || c.dnp || !c.productId) continue;
    const list = byProduct.get(c.productId) ?? [];
    list.push(c);
    byProduct.set(c.productId, list);
  }
  const sharedDefinitionGroups: SharedDefinitionGroupCheck[] = [];
  for (const [productId, group] of byProduct) {
    if (group.length < 2) continue;
    const matchedOccs = group.map(g => occByRefdes.get(g.refdes)).filter((o): o is InspectedStepOccurrence => !!o);
    const first = matchedOccs[0];
    const definitionSharedInDoc = matchedOccs.length === group.length && matchedOccs.slice(1).every(
      o => first.sharesDefinitionWithIds.includes(o.path),
    );
    const distinctWorldBoundsVerified = group.every(g => {
      const check = componentChecks.find(c => c.refdes === g.refdes);
      return check?.status === 'matched';
    });
    sharedDefinitionGroups.push({
      productId,
      refdesList: group.map(g => g.refdes),
      definitionSharedInDoc,
      distinctWorldBoundsVerified,
    });
  }

  const unexpectedOccurrences = occurrences
    .filter(o => !matchedOccPaths.has(o.path))
    .map(o => o.name);

  const flipDiagnostics: FlipDiagnostics = {
    xFlipDetected,
    yFlipDetected,
    rot180Detected,
    zFlipDetected,
    anyFlipDetected: xFlipDetected || yFlipDetected || rot180Detected || zFlipDetected,
  };

  const holesMatched = holes.filter(h => h.matched).length;
  const boardOk = boardIssues.length === 0 && holesMatched === manifest.board.mountingHoles.length && !flipDiagnostics.anyFlipDetected;
  const populatedExpected = componentChecks.filter(c => c.populated).length;
  const matched = componentChecks.filter(c => c.status === 'matched').length;
  const mismatched = componentChecks.filter(c => c.status === 'mismatch').length;
  const missingStepModels = componentChecks.filter(c => c.status === 'missing_step_model').length;
  const dnpOmitted = componentChecks.filter(c => c.status === 'dnp_omitted').length;
  const dnpUnexpected = componentChecks.filter(c => c.status === 'dnp_unexpectedly_present').length;

  const allOk = unitsOk && boardOk && mismatched === 0 && missingStepModels === 0 && dnpUnexpected === 0 && unexpectedOccurrences.length === 0;

  return {
    completenessStatus: allOk ? 'verified' : 'incomplete',
    completenessLabel: allOk ? 'Verified' : 'Incomplete',
    units,
    unitsOk,
    manifestApplied: true,
    specimen: manifest.specimen,
    assemblyBoundsMM,
    totalVolumeMM3,
    occurrenceCount: occurrences.length,
    occurrences,
    boardCheck: {
      ok: boardOk,
      ...(boardOcc ? {
        identifiedPath: boardOcc.path,
        identifiedName: boardOcc.name,
        actualBoundsMM: boardOcc.worldBoundsMM,
        actualSizeMM: boardOcc.sizeMM,
        actualThicknessMM: boardOcc.sizeMM?.[2] ?? null,
        actualVolumeMM3: boardOcc.volumeMM3,
      } : {}),
      holes,
      extraBoresCount,
      flipDiagnostics,
      issues: boardIssues,
    },
    components: componentChecks,
    sharedDefinitionGroups,
    unexpectedOccurrences,
    unknownReasons: [],
    summary: {
      populatedExpected,
      matched,
      mismatched,
      missingStepModels,
      dnpOmitted,
      dnpUnexpected,
      holesMatched,
      holesExpected: manifest.board.mountingHoles.length,
    },
  };
}

/**
 * Evaluate the root document and all visible top-level instances into world-space bodies
 * using the synchronous kernel/model evaluator.
 */
export function evaluateStepAssemblyBodies(doc: StudioDoc): {
  readonly rootBodies: readonly BodyResult[];
  readonly instanceBodies: ReadonlyMap<string, readonly BodyResult[]>;
} {
  const rootEval = doc.nodes?.length ? evaluateDoc(doc, 0) : null;
  const rootBodies = rootEval && rootEval.ok ? rootEval.bodies : [];
  const instanceBodies = new Map<string, readonly BodyResult[]>();
  for (const inst of doc.instances ?? []) {
    if (inst.hidden) continue;
    const base = placedBase(inst, doc);
    const placed = placedDoc(inst, doc);
    const ev = evaluatePlaced(placed, base, placementOf(inst), 0);
    instanceBodies.set(inst.id, ev.ok ? ev.bodies : []);
  }
  return { rootBodies, instanceBodies };
}

/**
 * Evaluate a `StudioDoc` (root + placed instances) synchronously using the kernel/model evaluator
 * and run `verifyPcbStepAssembly` against an optional `PcbStepManifest`.
 */
export function evaluateAndVerifyPcbStepAssembly(
  doc: StudioDoc,
  manifest?: PcbStepManifest | null,
): PcbStepVerificationReport {
  return verifyPcbStepAssembly(doc, evaluateStepAssemblyBodies(doc), manifest);
}

/**
 * Verify `doc` against `manifest`, scoping into a nested PCB sub-assembly `PartInstance`
 * when the outer document is an enclosure assembly holding the board as a placed sub-assembly.
 */
export function verifyPcbStepAssemblyForManifest(
  doc: StudioDoc,
  evaluated: {
    readonly rootBodies?: readonly BodyResult[];
    readonly instanceBodies?: ReadonlyMap<string, readonly BodyResult[]>;
  },
  manifest?: PcbStepManifest | null,
): PcbStepVerificationReport {
  if (!manifest) {
    return verifyPcbStepAssembly(doc, evaluated, null);
  }
  const boardCandidates = [manifest.board.id, manifest.board.name, manifest.board.productId]
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .map(s => s.trim().toLowerCase());
  const topMatches = (doc.instances ?? []).some(inst => {
    if (inst.hidden) return false;
    const names = [inst.id, inst.name, inst.part?.id, inst.part?.source]
      .filter((s): s is string => typeof s === 'string')
      .map(s => s.trim().toLowerCase());
    return boardCandidates.some(c => names.includes(c));
  });
  if (!topMatches) {
    for (const inst of doc.instances ?? []) {
      if (inst.hidden || !inst.doc.instances?.length) continue;
      const hasChildBoard = inst.doc.instances.some(c => {
        if (c.hidden) return false;
        const names = [c.id, c.name, c.part?.id, c.part?.source]
          .filter((s): s is string => typeof s === 'string')
          .map(s => s.trim().toLowerCase());
        return boardCandidates.some(x => names.includes(x));
      });
      if (hasChildBoard) {
        return evaluateAndVerifyPcbStepAssembly(inst.doc, manifest);
      }
    }
  }
  return verifyPcbStepAssembly(doc, evaluated, manifest);
}
