/**
 * KiCad PCB–Enclosure Mechanical Fit Verifier (`@barocss/cad-model/io/pcbEnclosureFit`).
 *
 * Stage 2 (#758) read-only mechanical fit inspection built on Stage 1 (#757) STEP/PCB verification:
 * - Audits existing `checkInterferencePairs` / `Measure` support boundaries (root-only vs full assembly).
 * - Never mutates `StudioDoc`, PCB, or enclosure geometry.
 * - Verifies mounting hole centers & diameters against enclosure datums/standoffs.
 * - Verifies lid clearance against the tallest PCB component (plus all evaluated PCB solids).
 * - Verifies USB/panel connector alignment against measured wall cutouts.
 * - Evaluates synthetic cable-plug insertion envelopes ONLY when explicitly declared.
 * - Separates missing parts and unsupported geometry as `'untested'` ('미검사'), never `'pass'`.
 */
import {
  booleanAnalytic,
  composeStepPlacement,
  STEP_IDENTITY_PLACEMENT,
  type StepPlacement,
  brepMassProperties,
  evaluateCadPart,
  meshClearance,
  nearestDistance2,
  rayHit,
  transformBrep,
  triangleBvh,
  type Brep,
  type Matrix3,
  type TriangleBvh,
} from '@barocss/cad';
import { brepEnclosingBounds } from '@barocss/cad/brep';
import { applyMat3 } from '../util/rotation';
import type { PartInstance, StudioDoc } from '../doc/types';
import { partBreps, type BodyResult } from '../engine/evaluate';
import { boundsOf } from '../engine/bounds';
import type { DisplayMesh } from '../engine/mesh';
import { bodiesWithin } from '../engine/occurrences';
import { placedBase } from '../engine/placedDoc';
import { placementOf } from '../engine/placement';
import {
  collectStepOccurrenceDetails,
  extractVerticalCircularBosses,
  extractVerticalCircularBores,
  type ExtractedCircularBore,
  type PcbStepBoundsMM,
  type PcbStepManifest,
  type StepOccurrenceDetail,
} from './pcbStepCheck';

export type PcbFitCheckStatus = 'pass' | 'fail' | 'untested';
export type ConnectorInsertionAxis = '+Y' | '-Y' | '+X' | '-X';

export interface EnclosureDatumSpec {
  readonly name?: string;
  readonly boardTargetName?: string;
  readonly enclosureBaseTargetName?: string;
  readonly enclosureLidTargetName?: string;
  readonly standoffTopZMM?: number;
  readonly expectedBoardOriginWorldMM?: readonly [number, number, number];
  readonly expectedBoardRotationDeg?: readonly [number, number, number];
  readonly toleranceMM?: number;
}

/** Synthetic clearance cylinder in the board leaf's original coordinate system (mm). */
interface MountingPassageEnvelope {
  readonly centerBoardMM: readonly [number, number];
  readonly zSpanBoardMM: readonly [number, number];
  readonly diameterMM: number;
}

export interface EnclosureMountingFitExpectation {
  readonly passage?: MountingPassageEnvelope;
  readonly id: string;
  readonly enclosureDatumCenterMM: readonly [number, number];
  readonly expectedBoardDiameterMM: number;
  readonly expectedEnclosureBoreDiameterMM?: number;
  readonly expectedStandoffOuterDiameterMM?: number;
  readonly toleranceMM?: number;
}

export interface EnclosureLidClearanceExpectation {
  readonly lidTargetName?: string;
  readonly tallestComponentRefdes?: string;
  readonly minClearanceMM: number;
  readonly expectedLidInnerZMM?: number;
  readonly toleranceMM?: number;
}

export interface SyntheticCablePlugEnvelope {
  readonly id?: string;
  readonly name?: string;
  readonly noseSizeUVMM: readonly [number, number];
  readonly noseLengthMM: number;
  readonly shoulderSizeUVMM: readonly [number, number];
  readonly shoulderLengthMM?: number;
  readonly seatedTipCoordMM: number;
  readonly minClearanceMM?: number;
}

export interface EnclosureConnectorPortExpectation {
  readonly id: string;
  readonly connectorRefdes: string;
  readonly panelTargetName?: string;
  readonly insertionAxis: ConnectorInsertionAxis;
  readonly wallSpanMM: readonly [number, number];
  readonly expectedOpeningCenterUVMM: readonly [number, number];
  readonly expectedOpeningSizeUVMM: readonly [number, number];
  readonly minPortMarginUVMM?: readonly [number, number];
  readonly toleranceMM?: number;
  readonly cablePlug?: SyntheticCablePlugEnvelope;
}

export interface PcbEnclosureFitSpec {
  readonly version: 1;
  readonly specimen: {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
    readonly provenance?: {
      readonly sourceLicense: string;
      readonly notes?: readonly string[];
    };
  };
  readonly datum: EnclosureDatumSpec;
  readonly mountingHoles: readonly EnclosureMountingFitExpectation[];
  readonly lidClearance: EnclosureLidClearanceExpectation;
  readonly connectorPorts: readonly EnclosureConnectorPortExpectation[];
}

export interface FitScopeAudit {
  readonly checkInterferenceScope: 'root-base-bodies-only';
  readonly rootBodyCount: number;
  readonly placedInstanceCount: number;
  readonly resolvedOccurrenceCount: number;
  readonly liveMeasurementScope: 'base-and-top-instance-faces-only';
  readonly stage2FitBasis: 'full-assembly-world-brep-and-bvh';
}

type MountingPassageResult =
  | { readonly status: 'not-requested' }
  | { readonly status: 'untested'; readonly reason: string }
  | { readonly status: 'pass' | 'fail'; readonly overlapVolumeMM3: number };

export interface MountingHoleFitResult {
  /** Center, diameter and standoff checks keep their own status. */
  readonly passage: MountingPassageResult;
  readonly id: string;
  readonly status: PcbFitCheckStatus;
  readonly enclosureDatumCenterMM: readonly [number, number];
  readonly expectedBoardDiameterMM: number;
  readonly pcbCenterMM?: readonly [number, number];
  readonly pcbDiameterMM?: number;
  readonly centerDeltaMM?: readonly [number, number];
  readonly centerOffsetMM?: number;
  readonly diameterErrorMM?: number;
  readonly enclosureBoreCenterMM?: readonly [number, number];
  readonly enclosureBoreDiameterMM?: number;
  readonly enclosureBossDiameterMM?: number;
  readonly toleranceMM: number;
  readonly reason: string;
}

export interface LidClearanceFitResult {
  readonly status: PcbFitCheckStatus;
  readonly lidTargetName: string;
  readonly tallestRefdes?: string;
  readonly tallestWorldBoundsMM?: PcbStepBoundsMM | null;
  readonly componentTopZMM?: number;
  readonly lidInnerZMM?: number;
  readonly clearanceMM?: number;
  readonly meshClearanceMM?: number;
  readonly minClearanceMM: number;
  readonly overlapVolumeMM3?: number | null;
  readonly reason: string;
}

export interface CablePlugInsertionFitResult {
  readonly status: PcbFitCheckStatus;
  readonly evaluated: boolean;
  readonly plugId?: string;
  readonly plugName?: string;
  readonly insertionAxis: ConnectorInsertionAxis;
  readonly wallSpanMM: readonly [number, number];
  readonly noseSizeUVMM?: readonly [number, number];
  readonly noseLengthMM?: number;
  readonly shoulderSizeUVMM?: readonly [number, number];
  readonly seatedTipCoordMM?: number;
  readonly shoulderCoordMM?: number;
  readonly axialShoulderClearanceMM?: number;
  readonly radialOpeningMarginUVMM?: readonly [number, number];
  readonly noseOverlapVolumeMM3?: number | null;
  readonly shoulderOverlapVolumeMM3?: number | null;
  readonly noseBoundsMM?: PcbStepBoundsMM;
  readonly shoulderBoundsMM?: PcbStepBoundsMM;
  readonly overlapBoundsMM?: PcbStepBoundsMM;
  readonly reason: string;
}

export interface ConnectorPortFitResult {
  readonly id: string;
  readonly connectorRefdes: string;
  readonly status: PcbFitCheckStatus;
  readonly insertionAxis: ConnectorInsertionAxis;
  readonly wallSpanMM: readonly [number, number];
  readonly connectorCenterUVMM?: readonly [number, number];
  readonly connectorFrontSizeUVMM?: readonly [number, number];
  readonly connectorFrontCoordMM?: number;
  readonly connectorWorldBoundsMM?: PcbStepBoundsMM | null;
  readonly expectedOpeningCenterUVMM: readonly [number, number];
  readonly expectedOpeningSizeUVMM: readonly [number, number];
  readonly actualOpeningCenterUVMM?: readonly [number, number];
  readonly actualOpeningSizeUVMM?: readonly [number, number];
  readonly openingCenterOffsetUVMM?: readonly [number, number];
  readonly portMarginUVMM?: readonly [number, number];
  readonly occluded: boolean;
  readonly connectorOverlapVolumeMM3?: number | null;
  readonly cablePlug: CablePlugInsertionFitResult;
  readonly reason: string;
}

export interface AssemblyInterferencePairResult {
  readonly aPath: string;
  readonly aName: string;
  readonly bPath: string;
  readonly bName: string;
  readonly status: 'clear' | 'touching' | 'overlap' | 'untested';
  readonly meshClearanceMM: number;
  readonly overlapVolumeMM3: number | null;
  readonly overlapBoundsMM?: PcbStepBoundsMM;
  readonly reason: string;
}

export interface PcbEnclosureFitReport {
  readonly populationRevision?: string;
  readonly populationManifestId?: string;
  readonly fitStatus: PcbFitCheckStatus;
  readonly fitLabel: 'ALIGNMENT AND CLEARANCE PASS' | 'FIT PASS' | 'FIT FAIL' | 'UNTESTED · 미검사';
  readonly readOnly: true;
  readonly specimen: PcbEnclosureFitSpec['specimen'];
  readonly scopeAudit: FitScopeAudit;
  readonly datumCheck: {
    readonly status: PcbFitCheckStatus;
    readonly boardName?: string;
    readonly boardWorldBoundsMM?: PcbStepBoundsMM | null;
    readonly boardBottomZMM?: number;
    readonly standoffTopZMM?: number;
    readonly seatingGapMM?: number;
    readonly reason: string;
  };
  readonly mountingHoles: readonly MountingHoleFitResult[];
  readonly lidClearance: LidClearanceFitResult;
  readonly connectorPorts: readonly ConnectorPortFitResult[];
  readonly assemblyPairs: readonly AssemblyInterferencePairResult[];
  readonly untestedReasons: readonly string[];
  readonly missingManifestComponents: readonly string[];
  readonly summary: {
    readonly holesPass: number;
    readonly holesFail: number;
    readonly holesUntested: number;
    readonly holesExpected: number;
    readonly portsPass: number;
    readonly portsFail: number;
    readonly portsUntested: number;
    readonly plugsPass: number;
    readonly plugsFail: number;
    readonly plugsUntested: number;
    readonly clashes: number;
    readonly touching: number;
    readonly untestedPairs: number;
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const isFiniteNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

function readVec2(v: unknown, label: string): [number, number] {
  if (!Array.isArray(v) || v.length !== 2 || !isFiniteNum(v[0]) || !isFiniteNum(v[1])) {
    throw new Error(`PCB enclosure fit spec: ${label} must be a finite [u, v] pair`);
  }
  return [v[0], v[1]];
}

function readPosVec2(v: unknown, label: string): [number, number] {
  const out = readVec2(v, label);
  if (out[0] <= 0 || out[1] <= 0) {
    throw new Error(`PCB enclosure fit spec: ${label} entries must be positive`);
  }
  return out;
}

function readVec3(v: unknown, label: string): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3 || !isFiniteNum(v[0]) || !isFiniteNum(v[1]) || !isFiniteNum(v[2])) {
    throw new Error(`PCB enclosure fit spec: ${label} must be a finite [x, y, z] triple`);
  }
  return [v[0], v[1], v[2]];
}

/** Parse and validate a version-1 `PcbEnclosureFitSpec` JSON string or object. */
export function parsePcbEnclosureFitSpec(input: string | unknown): PcbEnclosureFitSpec {
  const raw: unknown = typeof input === 'string'
    ? (() => {
        try { return JSON.parse(input); }
        catch (err) { throw new Error(`PCB enclosure fit spec is not valid JSON: ${err instanceof Error ? err.message : String(err)}`); }
      })()
    : input;
  if (!isRecord(raw) || raw.version !== 1) {
    throw new Error('PCB enclosure fit spec: expected { version: 1, ... }');
  }
  if (!isRecord(raw.specimen) || typeof raw.specimen.id !== 'string' || !raw.specimen.id.trim()
    || typeof raw.specimen.name !== 'string' || !raw.specimen.name.trim()) {
    throw new Error('PCB enclosure fit spec: specimen.id and specimen.name are required');
  }
  if (!isRecord(raw.datum)) {
    throw new Error('PCB enclosure fit spec: datum object is required');
  }
  if (!Array.isArray(raw.mountingHoles)) {
    throw new Error('PCB enclosure fit spec: mountingHoles must be an array');
  }
  if (!isRecord(raw.lidClearance) || !isFiniteNum(raw.lidClearance.minClearanceMM)) {
    throw new Error('PCB enclosure fit spec: lidClearance.minClearanceMM is required');
  }
  if (!Array.isArray(raw.connectorPorts)) {
    throw new Error('PCB enclosure fit spec: connectorPorts must be an array');
  }

  const mountingHoles: EnclosureMountingFitExpectation[] = raw.mountingHoles.map((h, i) => {
    if (!isRecord(h) || typeof h.id !== 'string' || !h.id.trim() || !isFiniteNum(h.expectedBoardDiameterMM) || h.expectedBoardDiameterMM <= 0) {
      throw new Error(`PCB enclosure fit spec: mountingHoles[${i}] requires id and positive expectedBoardDiameterMM`);
    }
    let passage: MountingPassageEnvelope | undefined;
    if (h.passage !== undefined) {
      const label = `mountingHoles[${i}].passage`;
      if (!isRecord(h.passage) || !isFiniteNum(h.passage.diameterMM) || h.passage.diameterMM <= 0) {
        throw new Error(`PCB enclosure fit spec: ${label} requires positive diameterMM`);
      }
      const zSpanBoardMM = readVec2(h.passage.zSpanBoardMM, `${label}.zSpanBoardMM`);
      if (zSpanBoardMM[0] >= zSpanBoardMM[1]) {
        throw new Error(`PCB enclosure fit spec: ${label}.zSpanBoardMM must increase`);
      }
      passage = {
        centerBoardMM: readVec2(h.passage.centerBoardMM, `${label}.centerBoardMM`),
        zSpanBoardMM,
        diameterMM: h.passage.diameterMM,
      };
    }
    return {
      ...(passage && { passage }),
      id: h.id.trim(),
      enclosureDatumCenterMM: readVec2(h.enclosureDatumCenterMM, `mountingHoles[${i}].enclosureDatumCenterMM`),
      expectedBoardDiameterMM: h.expectedBoardDiameterMM,
      ...(isFiniteNum(h.expectedEnclosureBoreDiameterMM) && h.expectedEnclosureBoreDiameterMM > 0
        ? { expectedEnclosureBoreDiameterMM: h.expectedEnclosureBoreDiameterMM }
        : {}),
      ...(isFiniteNum(h.expectedStandoffOuterDiameterMM) && h.expectedStandoffOuterDiameterMM > 0
        ? { expectedStandoffOuterDiameterMM: h.expectedStandoffOuterDiameterMM }
        : {}),
      ...(isFiniteNum(h.toleranceMM) && h.toleranceMM > 0 ? { toleranceMM: h.toleranceMM } : {}),
    };
  });

  const validAxes = new Set<ConnectorInsertionAxis>(['+Y', '-Y', '+X', '-X']);
  const connectorPorts: EnclosureConnectorPortExpectation[] = raw.connectorPorts.map((p, i) => {
    if (!isRecord(p) || typeof p.id !== 'string' || !p.id.trim() || typeof p.connectorRefdes !== 'string' || !p.connectorRefdes.trim()) {
      throw new Error(`PCB enclosure fit spec: connectorPorts[${i}] requires id and connectorRefdes`);
    }
    if (typeof p.insertionAxis !== 'string' || !validAxes.has(p.insertionAxis as ConnectorInsertionAxis)) {
      throw new Error(`PCB enclosure fit spec: connectorPorts[${i}].insertionAxis must be +Y, -Y, +X, or -X`);
    }
    let cablePlug: SyntheticCablePlugEnvelope | undefined;
    if (p.cablePlug !== undefined) {
      if (!isRecord(p.cablePlug) || !isFiniteNum(p.cablePlug.noseLengthMM) || p.cablePlug.noseLengthMM <= 0
        || !isFiniteNum(p.cablePlug.seatedTipCoordMM)) {
        throw new Error(`PCB enclosure fit spec: connectorPorts[${i}].cablePlug requires positive noseLengthMM and finite seatedTipCoordMM`);
      }
      cablePlug = {
        ...(typeof p.cablePlug.id === 'string' && p.cablePlug.id.trim() ? { id: p.cablePlug.id.trim() } : {}),
        ...(typeof p.cablePlug.name === 'string' && p.cablePlug.name.trim() ? { name: p.cablePlug.name.trim() } : {}),
        noseSizeUVMM: readPosVec2(p.cablePlug.noseSizeUVMM, `connectorPorts[${i}].cablePlug.noseSizeUVMM`),
        noseLengthMM: p.cablePlug.noseLengthMM,
        shoulderSizeUVMM: readPosVec2(p.cablePlug.shoulderSizeUVMM, `connectorPorts[${i}].cablePlug.shoulderSizeUVMM`),
        ...(isFiniteNum(p.cablePlug.shoulderLengthMM) && p.cablePlug.shoulderLengthMM > 0
          ? { shoulderLengthMM: p.cablePlug.shoulderLengthMM }
          : {}),
        seatedTipCoordMM: p.cablePlug.seatedTipCoordMM,
        ...(isFiniteNum(p.cablePlug.minClearanceMM) ? { minClearanceMM: p.cablePlug.minClearanceMM } : {}),
      };
    }
    return {
      id: p.id.trim(),
      connectorRefdes: p.connectorRefdes.trim(),
      ...(typeof p.panelTargetName === 'string' && p.panelTargetName.trim() ? { panelTargetName: p.panelTargetName.trim() } : {}),
      insertionAxis: p.insertionAxis as ConnectorInsertionAxis,
      wallSpanMM: readVec2(p.wallSpanMM, `connectorPorts[${i}].wallSpanMM`),
      expectedOpeningCenterUVMM: readVec2(p.expectedOpeningCenterUVMM, `connectorPorts[${i}].expectedOpeningCenterUVMM`),
      expectedOpeningSizeUVMM: readPosVec2(p.expectedOpeningSizeUVMM, `connectorPorts[${i}].expectedOpeningSizeUVMM`),
      ...(p.minPortMarginUVMM !== undefined ? { minPortMarginUVMM: readVec2(p.minPortMarginUVMM, `connectorPorts[${i}].minPortMarginUVMM`) } : {}),
      ...(isFiniteNum(p.toleranceMM) && p.toleranceMM > 0 ? { toleranceMM: p.toleranceMM } : {}),
      ...(cablePlug ? { cablePlug } : {}),
    };
  });

  const datum: EnclosureDatumSpec = {
    ...(typeof raw.datum.name === 'string' && raw.datum.name.trim() ? { name: raw.datum.name.trim() } : {}),
    ...(typeof raw.datum.boardTargetName === 'string' && raw.datum.boardTargetName.trim() ? { boardTargetName: raw.datum.boardTargetName.trim() } : {}),
    ...(typeof raw.datum.enclosureBaseTargetName === 'string' && raw.datum.enclosureBaseTargetName.trim()
      ? { enclosureBaseTargetName: raw.datum.enclosureBaseTargetName.trim() }
      : {}),
    ...(typeof raw.datum.enclosureLidTargetName === 'string' && raw.datum.enclosureLidTargetName.trim()
      ? { enclosureLidTargetName: raw.datum.enclosureLidTargetName.trim() }
      : {}),
    ...(isFiniteNum(raw.datum.standoffTopZMM) ? { standoffTopZMM: raw.datum.standoffTopZMM } : {}),
    ...(raw.datum.expectedBoardOriginWorldMM !== undefined
      ? { expectedBoardOriginWorldMM: readVec3(raw.datum.expectedBoardOriginWorldMM, 'datum.expectedBoardOriginWorldMM') }
      : {}),
    ...(raw.datum.expectedBoardRotationDeg !== undefined
      ? { expectedBoardRotationDeg: readVec3(raw.datum.expectedBoardRotationDeg, 'datum.expectedBoardRotationDeg') }
      : {}),
    ...(isFiniteNum(raw.datum.toleranceMM) && raw.datum.toleranceMM > 0 ? { toleranceMM: raw.datum.toleranceMM } : {}),
  };

  return {
    version: 1,
    specimen: {
      id: raw.specimen.id.trim(),
      name: raw.specimen.name.trim(),
      ...(typeof raw.specimen.description === 'string' && raw.specimen.description.trim() ? { description: raw.specimen.description.trim() } : {}),
      ...(isRecord(raw.specimen.provenance) && typeof raw.specimen.provenance.sourceLicense === 'string'
        ? {
            provenance: {
              sourceLicense: raw.specimen.provenance.sourceLicense,
              ...(Array.isArray(raw.specimen.provenance.notes)
                ? { notes: raw.specimen.provenance.notes.filter((s): s is string => typeof s === 'string') }
                : {}),
            },
          }
        : {}),
    },
    datum,
    mountingHoles,
    lidClearance: {
      ...(typeof raw.lidClearance.lidTargetName === 'string' && raw.lidClearance.lidTargetName.trim()
        ? { lidTargetName: raw.lidClearance.lidTargetName.trim() }
        : {}),
      ...(typeof raw.lidClearance.tallestComponentRefdes === 'string' && raw.lidClearance.tallestComponentRefdes.trim()
        ? { tallestComponentRefdes: raw.lidClearance.tallestComponentRefdes.trim() }
        : {}),
      minClearanceMM: raw.lidClearance.minClearanceMM,
      ...(isFiniteNum(raw.lidClearance.expectedLidInnerZMM) ? { expectedLidInnerZMM: raw.lidClearance.expectedLidInnerZMM } : {}),
      ...(isFiniteNum(raw.lidClearance.toleranceMM) && raw.lidClearance.toleranceMM > 0 ? { toleranceMM: raw.lidClearance.toleranceMM } : {}),
    },
    connectorPorts,
  };
}

function isSupportedSolidBody(body: BodyResult): boolean {
  return body.topology?.kind !== 'sheet'
    && body.family !== 'point-cloud'
    && typeof body.volume === 'number'
    && Number.isFinite(body.volume)
    && body.volume > 0
    && body.volumeBasis?.method !== 'tessellated'
    && body.areaBasis !== 'display mesh'
    && body.mesh.positions.length >= 12
    && body.mesh.indices.length >= 12;
}

function areBodiesSupported(bodies: readonly BodyResult[]): boolean {
  return bodies.length > 0 && bodies.every(isSupportedSolidBody);
}

function matchesTarget(d: StepOccurrenceDetail, targetName: string): boolean {
  const needle = targetName.trim().toLowerCase();
  if (!needle) return false;
  const o = d.occurrence;
  return [o.name, o.id, o.partId, o.partSource, ...o.productIds]
    .some(name => name?.trim().toLowerCase() === needle);
}

function findDetailByTarget(details: readonly StepOccurrenceDetail[], targetName: string): StepOccurrenceDetail | undefined {
  return details.find(d => matchesTarget(d, targetName));
}

function aabbOverlaps(a: PcbStepBoundsMM, b: PcbStepBoundsMM, pad = 1e-4): boolean {
  return !(
    a.max[0] < b.min[0] - pad || b.max[0] < a.min[0] - pad ||
    a.max[1] < b.min[1] - pad || b.max[1] < a.min[1] - pad ||
    a.max[2] < b.min[2] - pad || b.max[2] < a.min[2] - pad
  );
}

function minMeshClearanceBetweenBodies(a: readonly BodyResult[], b: readonly BodyResult[]): number {
  let best = Infinity;
  for (const ba of a) {
    for (const bb of b) {
      const c = meshClearance(ba.mesh.positions, ba.mesh.indices, bb.mesh.positions, bb.mesh.indices);
      if (c.distance < best) best = c.distance;
    }
  }
  return best;
}

function createWorldBrepResolver(
  doc: StudioDoc,
  evaluated: { readonly rootBodies: readonly BodyResult[]; readonly instanceBodies: ReadonlyMap<string, readonly BodyResult[]> },
) {
  let rootBrepsCache: Map<string, Brep> | null = null;
  const instBrepsCache = new Map<string, readonly { key: string; brep: Brep; faceNames: readonly string[] }[] | null>();

  const getRootBreps = (): Map<string, Brep> => {
    if (rootBrepsCache) return rootBrepsCache;
    rootBrepsCache = new Map();
    try {
      for (const item of partBreps(doc)) rootBrepsCache.set(item.key, item.brep);
    } catch {
      // Unresolved root B-reps remain absent so callers mark unsupported checks as untested.
    }
    return rootBrepsCache;
  };

  const getInstanceBreps = (inst: PartInstance) => {
    const cached = instBrepsCache.get(inst.id);
    if (cached !== undefined) return cached;
    try {
      const base = placedBase(inst, doc);
      const pose = placementOf(inst);
      const raw = partBreps(base);
      const evalBodies = evaluated.instanceBodies.get(inst.id) ?? [];
      const mat = pose.m as unknown as Matrix3;
      const list = raw.map((entry, idx) => ({
        key: entry.key,
        brep: transformBrep(entry.brep, { matrix: mat, offset: pose.t }),
        faceNames: (evalBodies[idx]?.mesh.faces ?? []).map(f => f.name),
      }));
      instBrepsCache.set(inst.id, list);
      return list;
    } catch {
      instBrepsCache.set(inst.id, null);
      return null;
    }
  };

  return (detail: StepOccurrenceDetail): Brep[] | null => {
    if (!areBodiesSupported(detail.bodies)) return null;
    if (detail.occurrence.path.startsWith('root/')) {
      const map = getRootBreps();
      const breps = detail.bodies.map(b => map.get(b.key)).filter((x): x is Brep => !!x);
      return breps.length === detail.bodies.length ? breps : null;
    }
    if (detail.occurrence.path === 'root') {
      const map = getRootBreps();
      const breps = detail.bodies.map(b => map.get(b.key)).filter((x): x is Brep => !!x);
      return breps.length === detail.bodies.length ? breps : null;
    }
    const [topId, childId] = detail.occurrence.path.split('/');
    const inst = (doc.instances ?? []).find(i => i.id === topId && !i.hidden);
    if (!inst) return null;
    const list = getInstanceBreps(inst);
    if (!list) return null;
    if (!childId) {
      const breps = detail.bodies.map(b => list.find(x => x.key === b.key)?.brep).filter((x): x is Brep => !!x);
      return breps.length === detail.bodies.length ? breps : null;
    }
    try {
      const idxs = bodiesWithin(inst.doc, list.map(x => x.faceNames), [childId]);
      const breps = idxs.map(k => list[k]?.brep).filter((x): x is Brep => !!x);
      return breps.length > 0 && breps.length === detail.bodies.length ? breps : null;
    } catch {
      return null;
    }
  };
}

function boundsOfBrep(brep: Brep): PcbStepBoundsMM | undefined {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let any = false;
  for (const v of brep.vertices) {
    any = true;
    if (v.point[0] < minX) minX = v.point[0];
    if (v.point[1] < minY) minY = v.point[1];
    if (v.point[2] < minZ) minZ = v.point[2];
    if (v.point[0] > maxX) maxX = v.point[0];
    if (v.point[1] > maxY) maxY = v.point[1];
    if (v.point[2] > maxZ) maxZ = v.point[2];
  }
  return any ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : undefined;
}

function brepIntersectionInfo(
  brepsA: readonly Brep[] | null,
  brepsB: readonly Brep[] | null,
): { volumeMM3: number; overlapBoundsMM?: PcbStepBoundsMM } | null {
  if (!brepsA?.length || !brepsB?.length) return null;
  let totalVol = 0;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let anyBox = false;
  try {
    for (const a of brepsA) {
      for (const b of brepsB) {
        const res = booleanAnalytic(a, b, 'intersection');
        if (!res.bodies.length) continue;
        const vol = brepMassProperties(res, 1).volume;
        if (!Number.isFinite(vol)) return null;
        totalVol += vol;
        if (vol > 1e-6) {
          const box = boundsOfBrep(res);
          if (box) {
            anyBox = true;
            for (let k = 0; k < 3; k++) {
              min[k] = Math.min(min[k], box.min[k]);
              max[k] = Math.max(max[k], box.max[k]);
            }
          }
        }
      }
    }
  } catch {
    return null;
  }
  return {
    volumeMM3: totalVol,
    ...(anyBox ? { overlapBoundsMM: { min, max } } : {}),
  };
}

function makeWorldBoxBrep(bounds: PcbStepBoundsMM): Brep {
  const [minX, minY, minZ] = bounds.min;
  const [maxX, maxY, maxZ] = bounds.max;
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [minX, minY], max: [maxX, maxY] },
      { id: 'bx', kind: 'extrude', sketch: 'sk', from: minZ, height: maxZ - minZ },
    ],
  });
  return part.outputs[0].brep;
}

function axisBasis(axis: ConnectorInsertionAxis): {
  axisIdx: 0 | 1;
  sign: 1 | -1;
  uIdx: 0 | 1;
  vIdx: 2;
  dir: [number, number, number];
} {
  switch (axis) {
    case '+Y': return { axisIdx: 1, sign: 1, uIdx: 0, vIdx: 2, dir: [0, 1, 0] };
    case '-Y': return { axisIdx: 1, sign: -1, uIdx: 0, vIdx: 2, dir: [0, -1, 0] };
    case '+X': return { axisIdx: 0, sign: 1, uIdx: 1, vIdx: 2, dir: [1, 0, 0] };
    case '-X': return { axisIdx: 0, sign: -1, uIdx: 1, vIdx: 2, dir: [-1, 0, 0] };
  }
}

function makeAxisAlignedBounds(
  axis: ConnectorInsertionAxis,
  centerUV: readonly [number, number],
  sizeUV: readonly [number, number],
  coordA: number,
  coordB: number,
): PcbStepBoundsMM {
  const { axisIdx, uIdx, vIdx } = axisBasis(axis);
  const min: [number, number, number] = [0, 0, 0];
  const max: [number, number, number] = [0, 0, 0];
  min[uIdx] = centerUV[0] - sizeUV[0] / 2;
  max[uIdx] = centerUV[0] + sizeUV[0] / 2;
  min[vIdx] = centerUV[1] - sizeUV[1] / 2;
  max[vIdx] = centerUV[1] + sizeUV[1] / 2;
  min[axisIdx] = Math.min(coordA, coordB);
  max[axisIdx] = Math.max(coordA, coordB);
  return { min, max };
}

function measureLidCeilingOverFootprint(
  lidBodies: readonly BodyResult[],
  compBounds: PcbStepBoundsMM,
): number | null {
  const lidBounds = boundsOf(lidBodies);
  const epsX = Math.min(0.05, 0.05 * (compBounds.max[0] - compBounds.min[0]));
  const epsY = Math.min(0.05, 0.05 * (compBounds.max[1] - compBounds.min[1]));
  const x0 = compBounds.min[0] + epsX;
  const x1 = compBounds.max[0] - epsX;
  const y0 = compBounds.min[1] + epsY;
  const y1 = compBounds.max[1] - epsY;
  if (!(x1 >= x0 && y1 >= y0)) return null;

  const rayStartZ = Math.min(compBounds.min[2], lidBounds.min[2]) - 1.0;
  const bvhs: TriangleBvh[] = lidBodies.map(b => triangleBvh(b.mesh.positions, b.mesh.indices));
  const dir = [0, 0, 1];
  let bestZ = Infinity;
  const steps = 6;
  for (let ix = 0; ix <= steps; ix++) {
    const x = x0 + ((x1 - x0) * ix) / steps;
    for (let iy = 0; iy <= steps; iy++) {
      const y = y0 + ((y1 - y0) * iy) / steps;
      const origin = [x, y, rayStartZ];
      for (const bvh of bvhs) {
        const d = rayHit(bvh, origin, dir, 1e-6);
        if (Number.isFinite(d)) {
          const z = rayStartZ + d;
          if (z < bestZ) bestZ = z;
        }
      }
    }
  }
  return Number.isFinite(bestZ) ? bestZ : null;
}

function extractConnectorFrontProfile(
  connBodies: readonly BodyResult[],
  axis: ConnectorInsertionAxis,
): {
  readonly frontBoundsUV: readonly [number, number, number, number];
  readonly frontCenterUV: readonly [number, number];
  readonly frontSizeUV: readonly [number, number];
  readonly frontCoordMM: number;
} | null {
  const { axisIdx, sign, uIdx, vIdx } = axisBasis(axis);
  const overall = boundsOf(connBodies);
  // Look for the connector face closest to the enclosure wall (facing outward against insertion direction).
  const targetCoord = sign > 0 ? overall.min[axisIdx] : overall.max[axisIdx];
  const outwardNormal = -sign;

  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  let matchedFace = false;
  for (const body of connBodies) {
    const m = body.mesh;
    for (const face of m.faces) {
      if (face.kind !== 'plane') continue;
      if (face.normal[axisIdx] * outwardNormal < 0.95) continue;
      if (Math.abs(face.centroid[axisIdx] - targetCoord) > 0.05) continue;
      for (let vi = 0; vi < m.faceOfVertex.length; vi++) {
        if (m.faceOfVertex[vi] !== face.index) continue;
        matchedFace = true;
        const u = m.positions[vi * 3 + uIdx];
        const v = m.positions[vi * 3 + vIdx];
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
      }
    }
  }
  if (!matchedFace) {
    uMin = overall.min[uIdx];
    uMax = overall.max[uIdx];
    vMin = overall.min[vIdx];
    vMax = overall.max[vIdx];
  }
  return {
    frontBoundsUV: [uMin, uMax, vMin, vMax],
    frontCenterUV: [(uMin + uMax) / 2, (vMin + vMax) / 2],
    frontSizeUV: [uMax - uMin, vMax - vMin],
    frontCoordMM: targetCoord,
  };
}

const PARITY_RAY_DIR = (() => {
  const raw = [1, 0.0137, 0.0071] as const;
  const norm = Math.hypot(raw[0], raw[1], raw[2]);
  return [raw[0] / norm, raw[1] / norm, raw[2] / norm] as const;
})();

function isPointOutsideBvh(mesh: DisplayMesh, bvh: TriangleBvh, p: readonly [number, number, number]): boolean {
  const b = mesh.bounds;
  const size = Math.max(1, b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
  const tol = 1e-6 * size;
  if (p[0] < b.min[0] - tol || p[0] > b.max[0] + tol
    || p[1] < b.min[1] - tol || p[1] > b.max[1] + tol
    || p[2] < b.min[2] - tol || p[2] > b.max[2] + tol) {
    return true;
  }
  if (nearestDistance2(bvh, p[0], p[1], p[2], (tol * 2) ** 2) <= tol * tol) {
    return false;
  }
  let crossings = 0;
  let ox = p[0], oy = p[1], oz = p[2];
  for (let step = 0; step < 128; step++) {
    const d = rayHit(bvh, [ox, oy, oz], PARITY_RAY_DIR, 1e-6);
    if (!Number.isFinite(d)) break;
    crossings++;
    const advance = d + 1e-5;
    ox += PARITY_RAY_DIR[0] * advance;
    oy += PARITY_RAY_DIR[1] * advance;
    oz += PARITY_RAY_DIR[2] * advance;
  }
  return crossings % 2 === 0;
}

function measureWallCutoutOpening(
  panelBodies: readonly BodyResult[],
  axis: ConnectorInsertionAxis,
  wallSpanMM: readonly [number, number],
  seedUV: readonly [number, number],
  expectedCenterUV: readonly [number, number],
  expectedSizeUV: readonly [number, number],
  connectorBoundsUV?: readonly [number, number, number, number],
): {
  readonly occluded: boolean;
  readonly connectorClear: boolean;
  readonly openBoundsUV?: readonly [number, number, number, number];
  readonly openCenterUV?: readonly [number, number];
  readonly openSizeUV?: readonly [number, number];
} {
  const { axisIdx, sign, uIdx, vIdx, dir } = axisBasis(axis);
  const wOuter = wallSpanMM[0];
  const wInner = wallSpanMM[1];
  const wMin = Math.min(wOuter, wInner);
  const wMax = Math.max(wOuter, wInner);
  const wMid = (wMin + wMax) / 2;
  const wallThickness = wMax - wMin;
  const rayStartCoord = wOuter - sign * 0.05;
  const requiredClearTravel = wallThickness + 0.08;
  const bvhs = panelBodies.map(b => ({ mesh: b.mesh, bvh: triangleBvh(b.mesh.positions, b.mesh.indices) }));

  const isPointOpen = (u: number, v: number): boolean => {
    const mid: [number, number, number] = [0, 0, 0];
    mid[axisIdx] = wMid;
    mid[uIdx] = u;
    mid[vIdx] = v;
    const origin: [number, number, number] = [0, 0, 0];
    origin[axisIdx] = rayStartCoord;
    origin[uIdx] = u;
    origin[vIdx] = v;
    for (const entry of bvhs) {
      if (!isPointOutsideBvh(entry.mesh, entry.bvh, mid)) return false;
      const hit = rayHit(entry.bvh, origin, dir, 1e-6);
      if (hit < requiredClearTravel) return false;
    }
    return true;
  };

  // Search for any open ray across expected opening & connector front profile.
  const searchU0 = Math.min(expectedCenterUV[0] - expectedSizeUV[0] * 0.75, connectorBoundsUV ? connectorBoundsUV[0] : Infinity);
  const searchU1 = Math.max(expectedCenterUV[0] + expectedSizeUV[0] * 0.75, connectorBoundsUV ? connectorBoundsUV[1] : -Infinity);
  const searchV0 = Math.min(expectedCenterUV[1] - expectedSizeUV[1] * 0.75, connectorBoundsUV ? connectorBoundsUV[2] : Infinity);
  const searchV1 = Math.max(expectedCenterUV[1] + expectedSizeUV[1] * 0.75, connectorBoundsUV ? connectorBoundsUV[3] : -Infinity);

  let openSeed: [number, number] | null = isPointOpen(seedUV[0], seedUV[1])
    ? [seedUV[0], seedUV[1]]
    : isPointOpen(expectedCenterUV[0], expectedCenterUV[1])
      ? [expectedCenterUV[0], expectedCenterUV[1]]
      : null;

  if (!openSeed) {
    const gridN = 12;
    for (let iu = 0; iu <= gridN && !openSeed; iu++) {
      const u = searchU0 + ((searchU1 - searchU0) * iu) / gridN;
      for (let iv = 0; iv <= gridN; iv++) {
        const v = searchV0 + ((searchV1 - searchV0) * iv) / gridN;
        if (isPointOpen(u, v)) {
          openSeed = [u, v];
          break;
        }
      }
    }
  }

  if (!openSeed) {
    return { occluded: true, connectorClear: false };
  }

  const panelBounds = boundsOf(panelBodies);
  const probeBoundary = (du: number, dv: number): number => {
    const coordIdx = du !== 0 ? uIdx : vIdx;
    const stepSign = du !== 0 ? du : dv;
    const seedCoord = du !== 0 ? openSeed![0] : openSeed![1];
    const maxReach = stepSign > 0
      ? Math.max(0.5, panelBounds.max[coordIdx] - seedCoord + 0.5)
      : Math.max(0.5, seedCoord - panelBounds.min[coordIdx] + 0.5);
    const marchStep = Math.min(0.25, Math.max(0.05, Math.min(expectedSizeUV[0], expectedSizeUV[1]) * 0.05));

    let lo = 0;
    let hi = maxReach;
    let hitWall = false;
    for (let d = marchStep; d <= maxReach; d += marchStep) {
      if (!isPointOpen(openSeed![0] + du * d, openSeed![1] + dv * d)) {
        hi = d;
        hitWall = true;
        break;
      }
      lo = d;
    }
    if (!hitWall) {
      return seedCoord + stepSign * maxReach;
    }
    for (let step = 0; step < 20; step++) {
      const mid = (lo + hi) / 2;
      if (isPointOpen(openSeed![0] + du * mid, openSeed![1] + dv * mid)) lo = mid;
      else hi = mid;
    }
    return seedCoord + stepSign * lo;
  };

  let uMin = probeBoundary(-1, 0);
  let uMax = probeBoundary(1, 0);
  let vMin = probeBoundary(0, -1);
  let vMax = probeBoundary(0, 1);

  // Snap to exact cutout wall face coordinates when an orthogonal cutout wall face matches within 0.02 mm.
  for (const body of panelBodies) {
    for (const face of body.mesh.faces) {
      if (face.kind !== 'plane' || Math.abs(face.normal[axisIdx]) > 1e-3) continue;
      if (face.centroid[axisIdx] < wMin - 0.02 || face.centroid[axisIdx] > wMax + 0.02) continue;
      if (Math.abs(face.normal[uIdx]) > 0.99) {
        const cU = face.centroid[uIdx];
        if (Math.abs(cU - uMin) < 0.02 && face.centroid[vIdx] >= vMin - 0.1 && face.centroid[vIdx] <= vMax + 0.1) uMin = cU;
        if (Math.abs(cU - uMax) < 0.02 && face.centroid[vIdx] >= vMin - 0.1 && face.centroid[vIdx] <= vMax + 0.1) uMax = cU;
      } else if (Math.abs(face.normal[vIdx]) > 0.99) {
        const cV = face.centroid[vIdx];
        if (Math.abs(cV - vMin) < 0.02 && face.centroid[uIdx] >= uMin - 0.1 && face.centroid[uIdx] <= uMax + 0.1) vMin = cV;
        if (Math.abs(cV - vMax) < 0.02 && face.centroid[uIdx] >= uMin - 0.1 && face.centroid[uIdx] <= uMax + 0.1) vMax = cV;
      }
    }
  }

  let connectorClear = true;
  if (connectorBoundsUV) {
    const [cu0, cu1, cv0, cv1] = connectorBoundsUV;
    const padU = Math.min(0.02, 0.02 * (cu1 - cu0));
    const padV = Math.min(0.02, 0.02 * (cv1 - cv0));
    const samples = 4;
    for (let iu = 0; iu <= samples && connectorClear; iu++) {
      const u = cu0 + padU + (((cu1 - padU) - (cu0 + padU)) * iu) / samples;
      for (let iv = 0; iv <= samples; iv++) {
        const v = cv0 + padV + (((cv1 - padV) - (cv0 + padV)) * iv) / samples;
        if (!isPointOpen(u, v)) {
          connectorClear = false;
          break;
        }
      }
    }
  }

  return {
    occluded: false,
    connectorClear,
    openBoundsUV: [uMin, uMax, vMin, vMax],
    openCenterUV: [(uMin + uMax) / 2, (vMin + vMax) / 2],
    openSizeUV: [uMax - uMin, vMax - vMin],
  };
}

function boardPlacement(doc: StudioDoc, path: string): StepPlacement | null {
  if (path === 'root' || path.startsWith('root/')) return STEP_IDENTITY_PLACEMENT;
  let pose = STEP_IDENTITY_PLACEMENT;
  for (const id of path.split('/')) {
    const inst = doc.instances?.find(i => i.id === id && !i.hidden);
    if (!inst) return null;
    const { m, t } = placementOf(inst);
    pose = composeStepPlacement(pose, { matrix: m as Matrix3, offset: t });
    doc = inst.doc;
  }
  // A container of several parts does not identify a single board frame.
  return doc.instances?.some(i => !i.hidden) ? null : pose;
}

/** Put the evaluated world solids back in board coordinates once for all requested passages. */
function boardPassageGeometry(pose: StepPlacement | null, world: readonly Brep[] | null) {
  if (!pose || !world?.length) return null;
  const { matrix: m, offset: t } = pose;
  const matrix: Matrix3 = [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
  const offset = applyMat3(matrix, [-t[0], -t[1], -t[2]]);
  try {
    const solids = world.map(solid => transformBrep(solid, { matrix, offset }));
    const bounds = solids.map(brepEnclosingBounds);
    return { solids, pose, bottom: Math.min(...bounds.map(b => b.min[2])), top: Math.max(...bounds.map(b => b.max[2])) };
  } catch {
    return null;
  }
}

function checkMountingPassage(
  envelope: MountingPassageEnvelope | undefined,
  geometry: ReturnType<typeof boardPassageGeometry>,
  matchedWorldCenter: readonly [number, number] | undefined,
): MountingPassageResult {
  if (!envelope) return { status: 'not-requested' };
  if (!geometry) return { status: 'untested', reason: 'Exact placed board solid unavailable.' };
  const { matrix: m, offset: t } = geometry.pose;
  // The alignment matcher returns centers of vertical world-space bores. Transform its
  // actual match into board XY. A tilted board needs an axis match the matcher cannot supply.
  if (!matchedWorldCenter || Math.hypot(m[2], m[5]) > 1e-8) {
    return { status: 'untested', reason: 'Matched board bore axis unavailable.' };
  }
  const dx = matchedWorldCenter[0] - t[0], dy = matchedWorldCenter[1] - t[1];
  const boardX = m[0] * dx + m[3] * dy;
  const boardY = m[1] * dx + m[4] * dy;
  if (Math.hypot(boardX - envelope.centerBoardMM[0], boardY - envelope.centerBoardMM[1]) > 1e-6) {
    return { status: 'untested', reason: 'Passage center does not match the assigned board bore.' };
  }
  const [bottom, top] = envelope.zSpanBoardMM;
  if (Math.abs(bottom - geometry.bottom) > 1e-6 || Math.abs(top - geometry.top) > 1e-6) {
    return { status: 'untested', reason: 'Declared passage ends do not match the board faces.' };
  }
  try {
    const cylinder = evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [
        { id: 'circle', kind: 'sketch', profile: 'circle', center: [...envelope.centerBoardMM], radius: envelope.diameterMM / 2 },
        { id: 'passage', kind: 'extrude', sketch: 'circle', from: bottom, height: top - bottom },
      ],
    }).outputs[0].brep;
    const info = brepIntersectionInfo(geometry.solids, [cylinder]);
    if (info) return { status: info.volumeMM3 > 0 ? 'fail' : 'pass', overlapVolumeMM3: info.volumeMM3 };
  } catch {
    // The kernel can refuse either construction or intersection.
  }
  return { status: 'untested', reason: 'Exact passage intersection unavailable.' };
}

function matchMountingHoles(
  expectations: readonly EnclosureMountingFitExpectation[],
  boardBores: readonly ExtractedCircularBore[],
  enclosureBores: readonly ExtractedCircularBore[],
  enclosureBosses: readonly ExtractedCircularBore[],
  defaultTol: number,
  boardHasUnsupportedCurvedBore: boolean,
  boardSupported: boolean,
): Omit<MountingHoleFitResult, 'passage'>[] {
  if (!boardSupported || boardHasUnsupportedCurvedBore) {
    return expectations.map(h => ({
      id: h.id,
      status: 'untested',
      enclosureDatumCenterMM: h.enclosureDatumCenterMM,
      expectedBoardDiameterMM: h.expectedBoardDiameterMM,
      toleranceMM: h.toleranceMM ?? defaultTol,
      reason: !boardSupported
        ? 'Untested (미검사): PCB board solid missing or unsupported geometry.'
        : 'Untested (미검사): PCB mounting hole lacks exact analytic cylinder metadata.',
    }));
  }

  // Optimal greedy pairing by smallest distance between expected enclosure datum and actual PCB bores.
  const pairs: { expIdx: number; boreIdx: number; dist: number }[] = [];
  for (let ei = 0; ei < expectations.length; ei++) {
    const target = expectations[ei].enclosureDatumCenterMM;
    for (let bi = 0; bi < boardBores.length; bi++) {
      const b = boardBores[bi];
      pairs.push({
        expIdx: ei,
        boreIdx: bi,
        dist: Math.hypot(b.centerMM[0] - target[0], b.centerMM[1] - target[1]),
      });
    }
  }
  pairs.sort((a, b) => a.dist - b.dist);
  const usedExp = new Set<number>();
  const usedBore = new Set<number>();
  const assignedBore = new Map<number, ExtractedCircularBore>();
  for (const p of pairs) {
    if (usedExp.has(p.expIdx) || usedBore.has(p.boreIdx)) continue;
    usedExp.add(p.expIdx);
    usedBore.add(p.boreIdx);
    assignedBore.set(p.expIdx, boardBores[p.boreIdx]);
  }

  const usedEncBores = new Set<number>();
  const usedEncBosses = new Set<number>();
  return expectations.map((h, ei) => {
    const tol = h.toleranceMM ?? defaultTol;
    const pcbBore = assignedBore.get(ei);
    if (!pcbBore) {
      return {
        id: h.id,
        status: 'fail',
        enclosureDatumCenterMM: h.enclosureDatumCenterMM,
        expectedBoardDiameterMM: h.expectedBoardDiameterMM,
        toleranceMM: tol,
        reason: `No PCB mounting bore found near datum (${h.enclosureDatumCenterMM[0].toFixed(2)}, ${h.enclosureDatumCenterMM[1].toFixed(2)}) mm.`,
      };
    }

    const dx = pcbBore.centerMM[0] - h.enclosureDatumCenterMM[0];
    const dy = pcbBore.centerMM[1] - h.enclosureDatumCenterMM[1];
    const centerOffsetMM = Math.hypot(dx, dy);
    const diameterErrorMM = Math.abs(pcbBore.diameterMM - h.expectedBoardDiameterMM);
    const issues: string[] = [];
    if (centerOffsetMM > tol) {
      issues.push(`center offset ${centerOffsetMM.toFixed(3)} mm (ΔX ${dx >= 0 ? '+' : ''}${dx.toFixed(3)}, ΔY ${dy >= 0 ? '+' : ''}${dy.toFixed(3)}) > tol ${tol.toFixed(3)} mm`);
    }
    if (diameterErrorMM > tol) {
      issues.push(`diameter Ø${pcbBore.diameterMM.toFixed(3)} mm != Ø${h.expectedBoardDiameterMM.toFixed(3)} mm`);
    }

    let encBore: ExtractedCircularBore | undefined;
    if (h.expectedEnclosureBoreDiameterMM !== undefined) {
      let bestIdx = -1;
      let bestD = Infinity;
      enclosureBores.forEach((b, idx) => {
        if (usedEncBores.has(idx)) return;
        const d = Math.hypot(b.centerMM[0] - h.enclosureDatumCenterMM[0], b.centerMM[1] - h.enclosureDatumCenterMM[1]);
        if (d < bestD) { bestD = d; bestIdx = idx; }
      });
      if (bestIdx >= 0) {
        usedEncBores.add(bestIdx);
        encBore = enclosureBores[bestIdx];
        if (bestD > tol) issues.push(`enclosure bore offset ${bestD.toFixed(3)} mm > tol ${tol.toFixed(3)} mm`);
        if (Math.abs(encBore.diameterMM - h.expectedEnclosureBoreDiameterMM) > tol) {
          issues.push(`enclosure bore Ø${encBore.diameterMM.toFixed(3)} != Ø${h.expectedEnclosureBoreDiameterMM.toFixed(3)} mm`);
        }
      } else {
        issues.push('enclosure standoff bore missing');
      }
    }

    let encBoss: ExtractedCircularBore | undefined;
    if (h.expectedStandoffOuterDiameterMM !== undefined) {
      let bestIdx = -1;
      let bestD = Infinity;
      enclosureBosses.forEach((b, idx) => {
        if (usedEncBosses.has(idx)) return;
        const d = Math.hypot(b.centerMM[0] - h.enclosureDatumCenterMM[0], b.centerMM[1] - h.enclosureDatumCenterMM[1]);
        if (d < bestD) { bestD = d; bestIdx = idx; }
      });
      if (bestIdx >= 0) {
        usedEncBosses.add(bestIdx);
        encBoss = enclosureBosses[bestIdx];
        if (bestD > tol) issues.push(`standoff boss offset ${bestD.toFixed(3)} mm > tol ${tol.toFixed(3)} mm`);
        if (Math.abs(encBoss.diameterMM - h.expectedStandoffOuterDiameterMM) > tol) {
          issues.push(`standoff OD Ø${encBoss.diameterMM.toFixed(3)} != Ø${h.expectedStandoffOuterDiameterMM.toFixed(3)} mm`);
        }
      } else {
        issues.push('enclosure standoff boss missing');
      }
    }

    const ok = issues.length === 0;
    return {
      id: h.id,
      status: ok ? 'pass' : 'fail',
      enclosureDatumCenterMM: h.enclosureDatumCenterMM,
      expectedBoardDiameterMM: h.expectedBoardDiameterMM,
      pcbCenterMM: pcbBore.centerMM,
      pcbDiameterMM: pcbBore.diameterMM,
      centerDeltaMM: [dx, dy],
      centerOffsetMM,
      diameterErrorMM,
      ...(encBore ? { enclosureBoreCenterMM: encBore.centerMM, enclosureBoreDiameterMM: encBore.diameterMM } : {}),
      ...(encBoss ? { enclosureBossDiameterMM: encBoss.diameterMM } : {}),
      toleranceMM: tol,
      reason: ok
        ? `Aligned at (${pcbBore.centerMM[0].toFixed(2)}, ${pcbBore.centerMM[1].toFixed(2)}) mm, Ø${pcbBore.diameterMM.toFixed(2)} mm`
        : issues.join('; '),
    };
  });
}

function collectPopulatedMissingFromManifest(
  manifest: PcbStepManifest | null | undefined,
  details: readonly StepOccurrenceDetail[],
): string[] {
  if (!manifest) return [];
  const missing: string[] = [];
  for (const c of manifest.components) {
    if (!c.populated || c.dnp) continue;
    const found = findDetailByTarget(details, c.refdes);
    if (!found || found.bodies.length === 0) missing.push(c.refdes);
  }
  return missing;
}

/**
 * Evaluate read-only PCB–enclosure mechanical fit (`#758`) against evaluated assembly bodies
 * and an explicit `PcbEnclosureFitSpec` (plus optional Stage 1 `PcbStepManifest` for missing-part checks).
 */
export function checkPcbEnclosureFit(
  doc: StudioDoc,
  evaluated: {
    readonly rootBodies?: readonly BodyResult[];
    readonly instanceBodies?: ReadonlyMap<string, readonly BodyResult[]>;
  },
  fitSpec: PcbEnclosureFitSpec,
  manifest?: PcbStepManifest | null,
): PcbEnclosureFitReport {
  const binding = doc.pcbFitBinding;
  if (binding) manifest = binding.manifest;
  const rootBodies = evaluated.rootBodies ?? [];
  const instanceBodies = evaluated.instanceBodies ?? new Map<string, readonly BodyResult[]>();
  const details = collectStepOccurrenceDetails(doc, rootBodies, instanceBodies, { includeRootWithInstances: true });
  const resolveBreps = createWorldBrepResolver(doc, { rootBodies, instanceBodies });

  const scopeAudit: FitScopeAudit = {
    checkInterferenceScope: 'root-base-bodies-only',
    rootBodyCount: rootBodies.length,
    placedInstanceCount: (doc.instances ?? []).filter(i => !i.hidden).length,
    resolvedOccurrenceCount: details.length,
    liveMeasurementScope: 'base-and-top-instance-faces-only',
    stage2FitBasis: 'full-assembly-world-brep-and-bvh',
  };

  const defaultTol = fitSpec.datum.toleranceMM ?? 0.05;
  const boardName = fitSpec.datum.boardTargetName ?? manifest?.board.name ?? 'RefBoard_PCB';
  const baseName = fitSpec.datum.enclosureBaseTargetName ?? 'Enclosure_Base';
  const lidName = fitSpec.lidClearance.lidTargetName ?? fitSpec.datum.enclosureLidTargetName ?? 'Enclosure_Lid';

  const boardDetail = findDetailByTarget(details, boardName);
  const baseDetail = findDetailByTarget(details, baseName);
  const lidDetail = findDetailByTarget(details, lidName);
  const populationDetails = binding?.targetInstanceId
    ? details.filter(d => d.occurrence.path.startsWith(binding.targetInstanceId + '/'))
    : details;
  const hostId = binding?.targetInstanceId ?? boardDetail?.occurrence.path.split('/')[0];
  const host = doc.instances?.find(instance => instance.id === hostId);
  const populationRevision = binding && !binding.targetInstanceId ? binding.revision : host?.part?.rev;
  if (binding?.targetInstanceId && populationRevision !== binding.revision) manifest = null;
  if (manifest?.specimen.populationRevisions && (!populationRevision || !manifest.specimen.populationRevisions.includes(populationRevision))) {
    manifest = null;
  }
  const missingManifestComponents = collectPopulatedMissingFromManifest(manifest, populationDetails);
  const untestedReasons: string[] = [];

  if (!manifest) untestedReasons.push('Component completeness unknown: no compatible population manifest.');
  if (missingManifestComponents.length > 0) {
    untestedReasons.push(
      `Populated component(s) missing 3D geometry (${missingManifestComponents.join(', ')}): unrepresented parts cannot be verified clear.`,
    );
  }

  // 1. Datum & seating check
  let datumCheck: PcbEnclosureFitReport['datumCheck'];
  if (!boardDetail || !areBodiesSupported(boardDetail.bodies)) {
    const msg = !boardDetail
      ? `Untested (미검사): PCB board "${boardName}" not found in assembly.`
      : `Untested (미검사): PCB board "${boardDetail.occurrence.name}" has unsupported non-solid/mesh-only geometry.`;
    untestedReasons.push(msg);
    datumCheck = { status: 'untested', boardName, reason: msg };
  } else {
    const boardBounds = boardDetail.occurrence.worldBoundsMM;
    const boardBottomZ = boardBounds?.min[2];
    const standoffTopZ = fitSpec.datum.standoffTopZMM;
    const seatingGapMM = boardBottomZ !== undefined && standoffTopZ !== undefined ? boardBottomZ - standoffTopZ : undefined;
    const seatingOk = seatingGapMM === undefined || Math.abs(seatingGapMM) <= defaultTol;
    datumCheck = {
      status: seatingOk ? 'pass' : 'fail',
      boardName: boardDetail.occurrence.name,
      boardWorldBoundsMM: boardBounds,
      ...(boardBottomZ !== undefined ? { boardBottomZMM: boardBottomZ } : {}),
      ...(standoffTopZ !== undefined ? { standoffTopZMM: standoffTopZ } : {}),
      ...(seatingGapMM !== undefined ? { seatingGapMM } : {}),
      reason: seatingGapMM === undefined
        ? `Board located at Z ${boardBottomZ?.toFixed(2) ?? '?'} mm`
        : seatingOk
          ? `Board bottom Z=${boardBottomZ!.toFixed(2)} mm flush on standoff datum Z=${standoffTopZ!.toFixed(2)} mm`
          : `Board bottom Z=${boardBottomZ!.toFixed(2)} mm deviates from standoff datum Z=${standoffTopZ!.toFixed(2)} mm by ${seatingGapMM.toFixed(3)} mm`,
    };
  }

  // 2. Mounting hole alignment & diameter check
  const boardSupported = !!boardDetail && areBodiesSupported(boardDetail.bodies);
  const boardBores = boardDetail ? extractVerticalCircularBores(boardDetail.bodies) : [];
  const boardHasUnsupportedCurvedBore = Boolean(
    boardDetail?.bodies.some(b =>
      b.mesh.faces.some(f => f.kind === 'curved' && !f.exact),
    ) && boardBores.length < fitSpec.mountingHoles.length,
  );
  const encBores = baseDetail && areBodiesSupported(baseDetail.bodies) ? extractVerticalCircularBores(baseDetail.bodies) : [];
  const encBosses = baseDetail && areBodiesSupported(baseDetail.bodies) ? extractVerticalCircularBosses(baseDetail.bodies) : [];
  const requested = fitSpec.mountingHoles.some(h => h.passage);
  const passageBoard = requested && boardDetail && populationDetails.includes(boardDetail)
    && populationDetails.filter(d => matchesTarget(d, boardName)).length === 1 ? boardDetail : null;
  const pose = passageBoard ? boardPlacement(doc, passageBoard.occurrence.path) : null;
  const geometry = boardPassageGeometry(pose, passageBoard && resolveBreps(passageBoard));
  const mountingHoles = matchMountingHoles(
    fitSpec.mountingHoles,
    boardBores,
    encBores,
    encBosses,
    defaultTol,
    boardHasUnsupportedCurvedBore,
    boardSupported,
  ).map((hole, i) => {
    const passage = checkMountingPassage(fitSpec.mountingHoles[i].passage, geometry, hole.pcbCenterMM);
    if (passage.status === 'untested') untestedReasons.push(`${hole.id} passage: ${passage.reason}`);
    return { ...hole, passage };
  });
  if (mountingHoles.some(h => h.status === 'untested')) {
    untestedReasons.push('Mounting hole check incomplete: missing or unsupported PCB bore geometry.');
  }

  // 3. Lid clearance against tallest PCB component (and all evaluated PCB components)
  const encPaths = new Set([baseDetail?.occurrence.path, lidDetail?.occurrence.path].filter((s): s is string => !!s));
  const pcbDetails = details.filter(d => !encPaths.has(d.occurrence.path));
  const pcbComponentDetails = pcbDetails.filter(d => d.occurrence.path !== boardDetail?.occurrence.path);

  let lidClearance: LidClearanceFitResult;
  const lidTol = fitSpec.lidClearance.toleranceMM ?? 0.02;
  const minLidClearance = fitSpec.lidClearance.minClearanceMM;
  if (!lidDetail || !areBodiesSupported(lidDetail.bodies)) {
    const msg = !lidDetail
      ? `Untested (미검사): Lid "${lidName}" not found in assembly.`
      : `Untested (미검사): Lid "${lidDetail.occurrence.name}" has unsupported non-solid/mesh-only geometry.`;
    untestedReasons.push(msg);
    lidClearance = {
      status: 'untested',
      lidTargetName: lidName,
      minClearanceMM: minLidClearance,
      reason: msg,
    };
  } else {
    const targetRef = fitSpec.lidClearance.tallestComponentRefdes;
    const explicitTallest = targetRef ? findDetailByTarget(pcbComponentDetails, targetRef) : undefined;
    const tallestFromAll = [...pcbComponentDetails]
      .filter(d => d.occurrence.worldBoundsMM)
      .sort((a, b) => (b.occurrence.worldBoundsMM!.max[2]) - (a.occurrence.worldBoundsMM!.max[2]))[0];
    const tallest = explicitTallest && tallestFromAll
      && (tallestFromAll.occurrence.worldBoundsMM!.max[2] > (explicitTallest.occurrence.worldBoundsMM?.max[2] ?? -Infinity) + 1e-6)
      ? tallestFromAll
      : (explicitTallest ?? tallestFromAll);

    if (targetRef && !explicitTallest) {
      const msg = `Untested (미검사): Tallest component "${targetRef}" is missing from the assembly.`;
      untestedReasons.push(msg);
      lidClearance = {
        status: 'untested',
        lidTargetName: lidDetail.occurrence.name,
        tallestRefdes: targetRef,
        minClearanceMM: minLidClearance,
        reason: msg,
      };
    } else if (!tallest || !areBodiesSupported(tallest.bodies) || !tallest.occurrence.worldBoundsMM) {
      const msg = `Untested (미검사): Tallest component "${tallest?.occurrence.name ?? targetRef ?? 'unknown'}" has unsupported or missing geometry.`;
      untestedReasons.push(msg);
      lidClearance = {
        status: 'untested',
        lidTargetName: lidDetail.occurrence.name,
        tallestRefdes: tallest?.occurrence.name ?? targetRef,
        minClearanceMM: minLidClearance,
        reason: msg,
      };
    } else {
      const tb = tallest.occurrence.worldBoundsMM;
      const compTopZ = tb.max[2];
      const lidBounds = lidDetail.occurrence.worldBoundsMM!;
      const ceilingZ = measureLidCeilingOverFootprint(lidDetail.bodies, tb) ?? lidBounds.min[2];
      const meshGap = minMeshClearanceBetweenBodies(tallest.bodies, lidDetail.bodies);
      let overlapVol: number | null = 0;
      let signedClearance = ceilingZ - compTopZ;
      if (meshGap <= 1e-4 || signedClearance < 0) {
        const lidBreps = resolveBreps(lidDetail);
        const compBreps = resolveBreps(tallest);
        const info = brepIntersectionInfo(compBreps, lidBreps);
        overlapVol = info ? info.volumeMM3 : null;
        if (overlapVol === null && meshGap <= 1e-4) {
          const msg = `Untested (미검사): Could not resolve exact B-rep intersection for ${tallest.occurrence.name} vs ${lidDetail.occurrence.name}.`;
          untestedReasons.push(msg);
          lidClearance = {
            status: 'untested',
            lidTargetName: lidDetail.occurrence.name,
            tallestRefdes: tallest.occurrence.name,
            tallestWorldBoundsMM: tb,
            componentTopZMM: compTopZ,
            lidInnerZMM: ceilingZ,
            meshClearanceMM: meshGap,
            minClearanceMM: minLidClearance,
            overlapVolumeMM3: null,
            reason: msg,
          };
        } else {
          if (signedClearance < 0 || (overlapVol ?? 0) > 1e-6) {
            signedClearance = Math.min(signedClearance, 0);
          }
          const ok = (overlapVol ?? 0) <= 1e-6 && signedClearance >= minLidClearance - lidTol;
          lidClearance = {
            status: ok ? 'pass' : 'fail',
            lidTargetName: lidDetail.occurrence.name,
            tallestRefdes: tallest.occurrence.name,
            tallestWorldBoundsMM: tb,
            componentTopZMM: compTopZ,
            lidInnerZMM: ceilingZ,
            clearanceMM: signedClearance,
            meshClearanceMM: meshGap,
            minClearanceMM: minLidClearance,
            overlapVolumeMM3: overlapVol,
            reason: (overlapVol ?? 0) > 1e-6 || signedClearance < 0
              ? `Lid interference: ${tallest.occurrence.name} (top Z=${compTopZ.toFixed(2)} mm) overlaps ${lidDetail.occurrence.name} (ceiling Z=${ceilingZ.toFixed(2)} mm) by ${Math.abs(signedClearance).toFixed(2)} mm (${(overlapVol ?? 0).toFixed(2)} mm³)`
              : ok
                ? `Clearance +${signedClearance.toFixed(2)} mm >= ${minLidClearance.toFixed(2)} mm (${tallest.occurrence.name} Z=${compTopZ.toFixed(2)} vs Lid Z=${ceilingZ.toFixed(2)} mm)`
                : `Insufficient lid clearance: +${signedClearance.toFixed(2)} mm < minimum ${minLidClearance.toFixed(2)} mm`,
          };
        }
      } else {
        const ok = signedClearance >= minLidClearance - lidTol;
        lidClearance = {
          status: ok ? 'pass' : 'fail',
          lidTargetName: lidDetail.occurrence.name,
          tallestRefdes: tallest.occurrence.name,
          tallestWorldBoundsMM: tb,
          componentTopZMM: compTopZ,
          lidInnerZMM: ceilingZ,
          clearanceMM: signedClearance,
          meshClearanceMM: meshGap,
          minClearanceMM: minLidClearance,
          overlapVolumeMM3: 0,
          reason: ok
            ? `Clearance +${signedClearance.toFixed(2)} mm >= ${minLidClearance.toFixed(2)} mm (${tallest.occurrence.name} Z=${compTopZ.toFixed(2)} vs Lid Z=${ceilingZ.toFixed(2)} mm)`
            : `Insufficient lid clearance: +${signedClearance.toFixed(2)} mm < minimum ${minLidClearance.toFixed(2)} mm`,
        };
      }
    }
  }

  // 4. Connector & panel opening + optional synthetic cable plug insertion checks
  const connectorPorts: ConnectorPortFitResult[] = fitSpec.connectorPorts.map(port => {
    const portTol = port.toleranceMM ?? defaultTol;
    const panelTarget = port.panelTargetName ?? baseName;
    const panelDetail = findDetailByTarget(details, panelTarget);
    const connDetail = findDetailByTarget(pcbComponentDetails, port.connectorRefdes);
    const plugMissingReason = 'Untested (미검사): Cable insertion clearance evaluated only when a synthetic plug envelope and insertion path are declared.';

    if (!panelDetail || !areBodiesSupported(panelDetail.bodies) || !connDetail || !areBodiesSupported(connDetail.bodies)) {
      const msg = !connDetail
        ? `Untested (미검사): Connector "${port.connectorRefdes}" missing from assembly.`
        : !panelDetail
          ? `Untested (미검사): Panel "${panelTarget}" missing from assembly.`
          : 'Untested (미검사): Connector or panel has unsupported non-solid/mesh-only geometry.';
      untestedReasons.push(msg);
      return {
        id: port.id,
        connectorRefdes: port.connectorRefdes,
        status: 'untested',
        insertionAxis: port.insertionAxis,
        wallSpanMM: port.wallSpanMM,
        expectedOpeningCenterUVMM: port.expectedOpeningCenterUVMM,
        expectedOpeningSizeUVMM: port.expectedOpeningSizeUVMM,
        occluded: false,
        cablePlug: {
          status: 'untested',
          evaluated: false,
          insertionAxis: port.insertionAxis,
          wallSpanMM: port.wallSpanMM,
          reason: port.cablePlug ? msg : plugMissingReason,
        },
        reason: msg,
      };
    }

    const frontProfile = extractConnectorFrontProfile(connDetail.bodies, port.insertionAxis)!;
    const cutout = measureWallCutoutOpening(
      panelDetail.bodies,
      port.insertionAxis,
      port.wallSpanMM,
      frontProfile.frontCenterUV,
      port.expectedOpeningCenterUVMM,
      port.expectedOpeningSizeUVMM,
      frontProfile.frontBoundsUV,
    );

    const connGap = minMeshClearanceBetweenBodies(connDetail.bodies, panelDetail.bodies);
    let connOverlapVol: number | null = 0;
    if (connGap <= 1e-4) {
      const info = brepIntersectionInfo(resolveBreps(connDetail), resolveBreps(panelDetail));
      connOverlapVol = info ? info.volumeMM3 : null;
    }

    const portIssues: string[] = [];
    let portMarginUVMM: [number, number] | undefined;
    let openingCenterOffsetUVMM: [number, number] | undefined;

    if (cutout.occluded || !cutout.openBoundsUV || !cutout.openCenterUV || !cutout.openSizeUV) {
      portIssues.push(
        `Port occluded: panel wall (${port.insertionAxis} ${port.wallSpanMM[0]}..${port.wallSpanMM[1]} mm) blocks ${port.connectorRefdes} opening`,
      );
    } else {
      const [ou0, ou1, ov0, ov1] = cutout.openBoundsUV;
      const [cu0, cu1, cv0, cv1] = frontProfile.frontBoundsUV;
      const marginU = Math.min(cu0 - ou0, ou1 - cu1);
      const marginV = Math.min(cv0 - ov0, ov1 - cv1);
      portMarginUVMM = [marginU, marginV];
      openingCenterOffsetUVMM = [
        frontProfile.frontCenterUV[0] - cutout.openCenterUV[0],
        frontProfile.frontCenterUV[1] - cutout.openCenterUV[1],
      ];

      const minReqU = port.minPortMarginUVMM?.[0] ?? 0;
      const minReqV = port.minPortMarginUVMM?.[1] ?? 0;
      if (!cutout.connectorClear || marginU < minReqU - portTol || marginV < minReqV - portTol) {
        portIssues.push(
          `Port cutout interferes with ${port.connectorRefdes} shroud (margins ΔU=${marginU.toFixed(2)}, ΔV=${marginV.toFixed(2)} mm)`,
        );
      }
      if (Math.abs(cutout.openCenterUV[0] - port.expectedOpeningCenterUVMM[0]) > portTol
        || Math.abs(cutout.openCenterUV[1] - port.expectedOpeningCenterUVMM[1]) > portTol) {
        portIssues.push(
          `Panel opening center (${cutout.openCenterUV[0].toFixed(2)}, ${cutout.openCenterUV[1].toFixed(2)}) != expected (${port.expectedOpeningCenterUVMM[0].toFixed(2)}, ${port.expectedOpeningCenterUVMM[1].toFixed(2)}) mm`,
        );
      }
      if (Math.abs(cutout.openSizeUV[0] - port.expectedOpeningSizeUVMM[0]) > portTol
        || Math.abs(cutout.openSizeUV[1] - port.expectedOpeningSizeUVMM[1]) > portTol) {
        portIssues.push(
          `Panel opening size ${cutout.openSizeUV[0].toFixed(2)}×${cutout.openSizeUV[1].toFixed(2)} mm != expected ${port.expectedOpeningSizeUVMM[0].toFixed(2)}×${port.expectedOpeningSizeUVMM[1].toFixed(2)} mm`,
        );
      }
    }
    if (connOverlapVol !== null && connOverlapVol > 1e-6) {
      portIssues.push(`Connector ${port.connectorRefdes} solid overlaps panel by ${connOverlapVol.toFixed(2)} mm³`);
    }

    const openingStatus: PcbFitCheckStatus = connOverlapVol === null && connGap <= 1e-4
      ? 'untested'
      : portIssues.length === 0
        ? 'pass'
        : 'fail';

    // 4b. Cable plug insertion evaluation ONLY when synthetic plug envelope is declared
    let cablePlug: CablePlugInsertionFitResult;
    if (!port.cablePlug) {
      untestedReasons.push(`${port.id}: ${plugMissingReason}`);
      cablePlug = {
        status: 'untested',
        evaluated: false,
        insertionAxis: port.insertionAxis,
        wallSpanMM: port.wallSpanMM,
        reason: plugMissingReason,
      };
    } else {
      const plug = port.cablePlug;
      const { sign } = axisBasis(port.insertionAxis);
      const shoulderLen = plug.shoulderLengthMM ?? 12;
      const minClear = plug.minClearanceMM ?? 0;
      const tipCoord = plug.seatedTipCoordMM;
      const shoulderCoord = tipCoord - sign * plug.noseLengthMM;
      const shoulderBackCoord = shoulderCoord - sign * shoulderLen;
      const wallOuter = port.wallSpanMM[0];

      // Axial shoulder clearance: positive when shoulder stays outside wall outer face (in approach direction).
      const axialShoulderClearanceMM = sign > 0 ? wallOuter - shoulderCoord : shoulderCoord - wallOuter;
      const noseBounds = makeAxisAlignedBounds(port.insertionAxis, frontProfile.frontCenterUV, plug.noseSizeUVMM, shoulderCoord, tipCoord);
      const shoulderBounds = makeAxisAlignedBounds(port.insertionAxis, frontProfile.frontCenterUV, plug.shoulderSizeUVMM, shoulderBackCoord, shoulderCoord);
      // Swept insertion envelopes from outside approach through seated pose.
      const approachCoord = wallOuter - sign * (shoulderLen + 10);
      const sweptNoseBounds = makeAxisAlignedBounds(port.insertionAxis, frontProfile.frontCenterUV, plug.noseSizeUVMM, approachCoord, tipCoord);
      const sweptShoulderBounds = makeAxisAlignedBounds(port.insertionAxis, frontProfile.frontCenterUV, plug.shoulderSizeUVMM, approachCoord, shoulderCoord);

      const panelBreps = resolveBreps(panelDetail);
      if (!panelBreps) {
        const msg = `Untested (미검사): Panel "${panelDetail.occurrence.name}" lacks exact B-rep for plug insertion check.`;
        untestedReasons.push(msg);
        cablePlug = {
          status: 'untested',
          evaluated: true,
          plugId: plug.id,
          plugName: plug.name,
          insertionAxis: port.insertionAxis,
          wallSpanMM: port.wallSpanMM,
          noseSizeUVMM: plug.noseSizeUVMM,
          noseLengthMM: plug.noseLengthMM,
          shoulderSizeUVMM: plug.shoulderSizeUVMM,
          seatedTipCoordMM: tipCoord,
          shoulderCoordMM: shoulderCoord,
          axialShoulderClearanceMM,
          noseBoundsMM: noseBounds,
          shoulderBoundsMM: shoulderBounds,
          reason: msg,
        };
      } else {
        const noseSweptBrep = makeWorldBoxBrep(sweptNoseBounds);
        const shoulderSweptBrep = makeWorldBoxBrep(sweptShoulderBounds);
        const noseInfo = brepIntersectionInfo([noseSweptBrep], panelBreps);
        const shoulderInfo = brepIntersectionInfo([shoulderSweptBrep], panelBreps);
        const radialOpeningMarginUVMM: [number, number] | undefined = cutout.openSizeUV
          ? [
              (cutout.openSizeUV[0] - plug.noseSizeUVMM[0]) / 2,
              (cutout.openSizeUV[1] - plug.noseSizeUVMM[1]) / 2,
            ]
          : undefined;

        if (!noseInfo || !shoulderInfo) {
          const msg = 'Untested (미검사): Cable plug B-rep intersection could not be completed.';
          untestedReasons.push(msg);
          cablePlug = {
            status: 'untested',
            evaluated: true,
            plugId: plug.id,
            plugName: plug.name,
            insertionAxis: port.insertionAxis,
            wallSpanMM: port.wallSpanMM,
            noseSizeUVMM: plug.noseSizeUVMM,
            noseLengthMM: plug.noseLengthMM,
            shoulderSizeUVMM: plug.shoulderSizeUVMM,
            seatedTipCoordMM: tipCoord,
            shoulderCoordMM: shoulderCoord,
            axialShoulderClearanceMM,
            ...(radialOpeningMarginUVMM ? { radialOpeningMarginUVMM } : {}),
            noseBoundsMM: noseBounds,
            shoulderBoundsMM: shoulderBounds,
            reason: msg,
          };
        } else {
          const plugIssues: string[] = [];
          if (noseInfo.volumeMM3 > 1e-6) {
            plugIssues.push(`Plug nose (${plug.noseSizeUVMM[0]}×${plug.noseSizeUVMM[1]} mm) collides with panel along insertion (${noseInfo.volumeMM3.toFixed(2)} mm³)`);
          }
          if (shoulderInfo.volumeMM3 > 1e-6) {
            plugIssues.push(
              `Plug shoulder (${plug.shoulderSizeUVMM[0]}×${plug.shoulderSizeUVMM[1]} mm) reaches ${port.insertionAxis[1]}=${shoulderCoord.toFixed(2)} mm and overlaps wall ${port.wallSpanMM[0]}..${port.wallSpanMM[1]} mm (${shoulderInfo.volumeMM3.toFixed(2)} mm³, axial clearance ${axialShoulderClearanceMM.toFixed(2)} mm)`,
            );
          } else if (axialShoulderClearanceMM < minClear - portTol) {
            plugIssues.push(
              `Plug shoulder axial clearance ${axialShoulderClearanceMM.toFixed(2)} mm < required ${minClear.toFixed(2)} mm`,
            );
          }
          const ok = plugIssues.length === 0;
          cablePlug = {
            status: ok ? 'pass' : 'fail',
            evaluated: true,
            plugId: plug.id,
            plugName: plug.name,
            insertionAxis: port.insertionAxis,
            wallSpanMM: port.wallSpanMM,
            noseSizeUVMM: plug.noseSizeUVMM,
            noseLengthMM: plug.noseLengthMM,
            shoulderSizeUVMM: plug.shoulderSizeUVMM,
            seatedTipCoordMM: tipCoord,
            shoulderCoordMM: shoulderCoord,
            axialShoulderClearanceMM,
            ...(radialOpeningMarginUVMM ? { radialOpeningMarginUVMM } : {}),
            noseOverlapVolumeMM3: noseInfo.volumeMM3,
            shoulderOverlapVolumeMM3: shoulderInfo.volumeMM3,
            noseBoundsMM: noseBounds,
            shoulderBoundsMM: shoulderBounds,
            ...(shoulderInfo.overlapBoundsMM
              ? { overlapBoundsMM: shoulderInfo.overlapBoundsMM }
              : noseInfo.overlapBoundsMM
                ? { overlapBoundsMM: noseInfo.overlapBoundsMM }
                : {}),
            reason: ok
              ? `Plug nose (${plug.noseLengthMM.toFixed(1)} mm) clears ${cutout.openSizeUV?.[0].toFixed(1) ?? '?'}×${cutout.openSizeUV?.[1].toFixed(1) ?? '?'} mm opening; shoulder stops at ${shoulderCoord.toFixed(2)} mm (+${axialShoulderClearanceMM.toFixed(2)} mm clear)`
              : plugIssues.join('; '),
          };
        }
      }
    }

    return {
      id: port.id,
      connectorRefdes: port.connectorRefdes,
      status: openingStatus,
      insertionAxis: port.insertionAxis,
      wallSpanMM: port.wallSpanMM,
      connectorCenterUVMM: frontProfile.frontCenterUV,
      connectorFrontSizeUVMM: frontProfile.frontSizeUV,
      connectorFrontCoordMM: frontProfile.frontCoordMM,
      connectorWorldBoundsMM: connDetail.occurrence.worldBoundsMM,
      expectedOpeningCenterUVMM: port.expectedOpeningCenterUVMM,
      expectedOpeningSizeUVMM: port.expectedOpeningSizeUVMM,
      ...(cutout.openCenterUV ? { actualOpeningCenterUVMM: cutout.openCenterUV } : {}),
      ...(cutout.openSizeUV ? { actualOpeningSizeUVMM: cutout.openSizeUV } : {}),
      ...(openingCenterOffsetUVMM ? { openingCenterOffsetUVMM } : {}),
      ...(portMarginUVMM ? { portMarginUVMM } : {}),
      occluded: cutout.occluded,
      connectorOverlapVolumeMM3: connOverlapVol,
      cablePlug,
      reason: openingStatus === 'pass'
        ? `Connector ${port.connectorRefdes} (${frontProfile.frontSizeUV[0].toFixed(2)}×${frontProfile.frontSizeUV[1].toFixed(2)} mm) aligned inside ${cutout.openSizeUV![0].toFixed(2)}×${cutout.openSizeUV![1].toFixed(2)} mm opening at (${cutout.openCenterUV![0].toFixed(2)}, ${cutout.openCenterUV![1].toFixed(2)}) mm`
        : portIssues.join('; ') || 'Connector/panel geometry could not be analytically verified.',
    };
  });

  // 5. General PCB-vs-Enclosure assembly pair interference check (separates touching from overlap & untested)
  const encDetails = [baseDetail, lidDetail].filter((d): d is StepOccurrenceDetail => !!d);
  const assemblyPairs: AssemblyInterferencePairResult[] = [];
  for (const pcbD of pcbDetails) {
    for (const encD of encDetails) {
      if (!areBodiesSupported(pcbD.bodies) || !areBodiesSupported(encD.bodies)) {
        assemblyPairs.push({
          aPath: pcbD.occurrence.path,
          aName: pcbD.occurrence.name,
          bPath: encD.occurrence.path,
          bName: encD.occurrence.name,
          status: 'untested',
          meshClearanceMM: NaN,
          overlapVolumeMM3: null,
          reason: 'Untested (미검사): unsupported non-solid/mesh-only geometry.',
        });
        continue;
      }
      const bA = pcbD.occurrence.worldBoundsMM;
      const bB = encD.occurrence.worldBoundsMM;
      if (!bA || !bB || !aabbOverlaps(bA, bB, 1e-4)) {
        const gap = bA && bB ? minMeshClearanceBetweenBodies(pcbD.bodies, encD.bodies) : Infinity;
        assemblyPairs.push({
          aPath: pcbD.occurrence.path,
          aName: pcbD.occurrence.name,
          bPath: encD.occurrence.path,
          bName: encD.occurrence.name,
          status: 'clear',
          meshClearanceMM: gap,
          overlapVolumeMM3: 0,
          reason: `Clear (${gap.toFixed(2)} mm)`,
        });
        continue;
      }
      const gap = minMeshClearanceBetweenBodies(pcbD.bodies, encD.bodies);
      if (gap > 1e-4) {
        assemblyPairs.push({
          aPath: pcbD.occurrence.path,
          aName: pcbD.occurrence.name,
          bPath: encD.occurrence.path,
          bName: encD.occurrence.name,
          status: 'clear',
          meshClearanceMM: gap,
          overlapVolumeMM3: 0,
          reason: `Clear (${gap.toFixed(2)} mm)`,
        });
        continue;
      }
      const info = brepIntersectionInfo(resolveBreps(pcbD), resolveBreps(encD));
      if (!info) {
        assemblyPairs.push({
          aPath: pcbD.occurrence.path,
          aName: pcbD.occurrence.name,
          bPath: encD.occurrence.path,
          bName: encD.occurrence.name,
          status: 'untested',
          meshClearanceMM: gap,
          overlapVolumeMM3: null,
          reason: 'Untested (미검사): exact B-rep unavailable to distinguish flush contact from solid overlap.',
        });
        continue;
      }
      if (info.volumeMM3 > 1e-6) {
        assemblyPairs.push({
          aPath: pcbD.occurrence.path,
          aName: pcbD.occurrence.name,
          bPath: encD.occurrence.path,
          bName: encD.occurrence.name,
          status: 'overlap',
          meshClearanceMM: gap,
          overlapVolumeMM3: info.volumeMM3,
          ...(info.overlapBoundsMM ? { overlapBoundsMM: info.overlapBoundsMM } : {}),
          reason: `Solid overlap ${info.volumeMM3.toFixed(2)} mm³`,
        });
      } else {
        assemblyPairs.push({
          aPath: pcbD.occurrence.path,
          aName: pcbD.occurrence.name,
          bPath: encD.occurrence.path,
          bName: encD.occurrence.name,
          status: 'touching',
          meshClearanceMM: gap,
          overlapVolumeMM3: 0,
          reason: 'Flush seating contact (0.00 mm³ overlap)',
        });
      }
    }
  }

  const holesPass = mountingHoles.filter(h => h.status === 'pass').length;
  const holesFail = mountingHoles.filter(h => h.status === 'fail').length;
  const holesUntested = mountingHoles.filter(h => h.status === 'untested').length;
  const portsPass = connectorPorts.filter(p => p.status === 'pass').length;
  const portsFail = connectorPorts.filter(p => p.status === 'fail').length;
  const portsUntested = connectorPorts.filter(p => p.status === 'untested').length;
  const plugsPass = connectorPorts.filter(p => p.cablePlug.status === 'pass').length;
  const plugsFail = connectorPorts.filter(p => p.cablePlug.status === 'fail').length;
  const plugsUntested = connectorPorts.filter(p => p.cablePlug.status === 'untested').length;
  const clashes = assemblyPairs.filter(p => p.status === 'overlap').length;
  const touching = assemblyPairs.filter(p => p.status === 'touching').length;
  const untestedPairs = assemblyPairs.filter(p => p.status === 'untested').length;

  const anyFail = datumCheck.status === 'fail'
    || holesFail > 0
    || mountingHoles.some(h => h.passage.status === 'fail')
    || lidClearance.status === 'fail'
    || portsFail > 0
    || plugsFail > 0
    || clashes > 0;

  const anyUntested = datumCheck.status === 'untested'
    || holesUntested > 0
    || lidClearance.status === 'untested'
    || portsUntested > 0
    || plugsUntested > 0
    || untestedPairs > 0
    || missingManifestComponents.length > 0
    || untestedReasons.length > 0;

  const fitStatus: PcbFitCheckStatus = anyFail ? 'fail' : anyUntested ? 'untested' : 'pass';
  const allPassagesChecked = mountingHoles.length > 0 && mountingHoles.every(h => h.passage.status === 'pass');
  const fitLabel = fitStatus === 'pass'
    ? allPassagesChecked ? 'FIT PASS' : 'ALIGNMENT AND CLEARANCE PASS'
    : fitStatus === 'fail'
      ? 'FIT FAIL'
      : 'UNTESTED · 미검사';

  return {
    fitStatus,
    fitLabel,
    populationRevision,
    populationManifestId: manifest?.specimen.id,
    readOnly: true,
    specimen: fitSpec.specimen,
    scopeAudit,
    datumCheck,
    mountingHoles,
    lidClearance,
    connectorPorts,
    assemblyPairs,
    untestedReasons,
    missingManifestComponents,
    summary: {
      holesPass,
      holesFail,
      holesUntested,
      holesExpected: mountingHoles.length,
      portsPass,
      portsFail,
      portsUntested,
      plugsPass,
      plugsFail,
      plugsUntested,
      clashes,
      touching,
      untestedPairs,
    },
  };
}
