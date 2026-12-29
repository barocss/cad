// Deterministic TopoKey v2 Mate Reference Signatures & 3-Stage Automatic Mate Rematching (#4414 / ASM-11).
//
// Stage 1 (`exact-id`): Exact persistent face/edge key preserved with compatible geometry.
// Stage 2 (`evolution-signature`): Assembly Cut topology promotion (`n<idx>.<face>` <-> `assembly-cut:<id>.<face>`),
//   split-face fragment lineage (`<face>#1`), and deterministic invariant TopoKey v2 surface/axis/radius signatures.
// Stage 3 (`geometric-proximity`): Multi-attribute analytic proximity scoring across MateKind-compatible faces,
//   returning calibrated [0, 1] confidence scores and Top-3 candidate diagnostics whenever a reference breaks.

import type { StudioDoc } from '../doc/types';
import { toSig, type Sig } from '../doc/refTypes';
import { solveDoc, type SolveProblem } from './edit';
import { tablesFor } from './faces';
import { kindsFor, type FaceTable, type Mate, type MateFace, type MateKind, type MateRef, type Vec3 } from './mates';

export type MateRematchStage = 'exact-id' | 'evolution-signature' | 'geometric-proximity';

export interface MateTopoKeyV2 {
  readonly topoKey: string;
  readonly digest: string;
  readonly partId: string;
  readonly faceKey: string;
  readonly surfaceKind: MateFace['kind'];
  readonly normalOrAxis?: Vec3;
  readonly origin: Vec3;
  readonly centroid?: Vec3;
  readonly radius?: number;
  readonly halfAngle?: number;
  readonly span?: readonly [number, number];
  readonly length?: number;
  readonly outer?: boolean;
  readonly assemblyCutId?: string;
}

export interface MateRematchCandidate {
  readonly faceKey: string;
  readonly topoKey: string;
  readonly surfaceKind: MateFace['kind'];
  readonly stage: MateRematchStage;
  /** Calibrated confidence score in [0, 1]. */
  readonly confidence: number;
  /** Non-negative analytic geometric dissimilarity (0 = identical). */
  readonly distanceScore: number;
  readonly reason: string;
}

export interface MateReferenceRematchReport {
  readonly mateId: string;
  readonly mateKind: MateKind;
  readonly end: 'a' | 'b';
  readonly partId: string;
  readonly oldFaceKey: string;
  readonly newFaceKey: string | null;
  readonly status: 'preserved' | 'retargeted' | 'broken';
  readonly stage?: MateRematchStage;
  readonly confidence: number;
  readonly topCandidates: readonly MateRematchCandidate[];
  readonly diagnostic?: string;
}

export interface BrokenMateReferenceDiagnostic {
  readonly code: 'ASM_TNP_BROKEN_REFERENCE';
  readonly mateId: string;
  readonly mateKind: MateKind;
  readonly end: 'a' | 'b';
  readonly partId: string;
  readonly brokenFaceKey: string;
  readonly brokenTopoKey?: string;
  readonly bothSidesBroken?: boolean;
  readonly reason: string;
  /** Up to Top-3 candidate faces ranked by descending confidence score. */
  readonly topCandidates: readonly MateRematchCandidate[];
}

export interface RematchAssemblyMatesOptions {
  /** Minimum calibrated confidence in [0, 1] to auto-accept a Stage 3 proximity candidate (default: 0.68). */
  readonly minConfidence?: number;
  /** Minimum confidence margin over runner-up candidate for Stage 3 acceptance (default: 0.06). */
  readonly minConfidenceMargin?: number;
  /** Maximum normal/axis tilt in degrees permitted during rematching (default: 15). */
  readonly maxTiltDeg?: number;
  /** Optional pre-captured TopoKey v2 map keyed by `${mateId}:a` / `${mateId}:b` or `${partId}::${faceKey}`. */
  readonly priorTopoKeys?: Readonly<Record<string, MateTopoKeyV2>>;
  /** Keep broken mates in `doc.mates` (unchanged ref) vs filtering when solving (default: true). */
  readonly keepBrokenMates?: boolean;
}

export interface RematchAssemblyMatesResult {
  readonly doc: StudioDoc;
  readonly reports: readonly MateReferenceRematchReport[];
  readonly brokenDiagnostics: readonly BrokenMateReferenceDiagnostic[];
  readonly solveProblems: readonly SolveProblem[];
  readonly totalReferences: number;
  readonly preservedCount: number;
  readonly retargetedCount: number;
  readonly brokenCount: number;
  /** Ratio `(preservedCount + retargetedCount) / totalReferences` in [0, 1] (1 when totalReferences === 0). */
  readonly retentionRate: number;
}

const qRound = (v: number, scale = 1e4): number => {
  const r = Math.round(v * scale) / scale;
  return Object.is(r, -0) ? 0 : r;
};

const qVec = (v: readonly number[], scale = 1e4): Vec3 => [
  qRound(v[0], scale),
  qRound(v[1], scale),
  qRound(v[2], scale),
];

const dot3 = (a: readonly number[], b: readonly number[]): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const dist3 = (a: readonly number[], b: readonly number[]): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function fnv1aHex(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function parseAssemblyCutPrefix(faceKey: string): { cutId?: string; suffix: string } {
  const m = /^assembly-cut:([^.|]+)(\..*)$/.exec(faceKey);
  if (m) return { cutId: m[1], suffix: m[2] };
  const dotIdx = faceKey.indexOf('.');
  return { suffix: dotIdx >= 0 ? faceKey.slice(dotIdx) : faceKey };
}

function stripFragmentSuffix(faceKey: string): string {
  return faceKey.replace(/#\d+$/g, '');
}

function directionOfFace(face: MateFace): Vec3 | undefined {
  switch (face.kind) {
    case 'plane':
      return qVec(face.normal, 1e6);
    case 'cylinder':
    case 'cone':
    case 'line':
    case 'circle':
    case 'slot':
      return qVec(face.axis, 1e6);
    default:
      return undefined;
  }
}

/**
 * Builds a deterministic `MateTopoKeyV2` descriptor and invariant signature digest for a single `MateFace`.
 */
export function buildMateTopoKeyV2(partId: string, faceKey: string, face: MateFace): MateTopoKeyV2 {
  const dir = directionOfFace(face);
  const origin = qVec(face.point);
  const centroid = face.kind === 'plane' && face.centre ? qVec(face.centre) : undefined;
  const radius =
    face.kind === 'cylinder' || face.kind === 'sphere' || face.kind === 'circle' || face.kind === 'slot'
      ? qRound(face.radius)
      : undefined;
  const halfAngle = face.kind === 'cone' ? qRound(face.half, 1e6) : undefined;
  const span =
    (face.kind === 'cylinder' || face.kind === 'cone' || face.kind === 'slot') && face.span
      ? ([qRound(face.span[0]), qRound(face.span[1])] as const)
      : undefined;
  const length =
    face.kind === 'line' || face.kind === 'curve' || face.kind === 'slot'
      ? qRound(face.length)
      : undefined;
  const outer =
    face.kind === 'cylinder' || face.kind === 'sphere' || face.kind === 'cone'
      ? face.outer
      : undefined;
  const { cutId } = parseAssemblyCutPrefix(faceKey);

  const sigPayload = JSON.stringify({
    k: face.kind,
    d: dir ?? null,
    r: radius ?? null,
    h: halfAngle ?? null,
    o: outer ?? null,
    c: cutId ?? null,
  });
  const digest = fnv1aHex(sigPayload);
  const dirTag = dir ? `${dir[0]},${dir[1]},${dir[2]}` : 'none';
  const radTag = radius !== undefined ? `:r=${radius}` : '';
  const cutTag = cutId ? `:cut=${cutId}` : '';
  const topoKey = `tk2:${partId}:${stripFragmentSuffix(faceKey)}:${face.kind}:${dirTag}${radTag}${cutTag}:${digest}`;

  return {
    topoKey,
    digest,
    partId,
    faceKey,
    surfaceKind: face.kind,
    ...(dir ? { normalOrAxis: dir } : {}),
    origin,
    ...(centroid ? { centroid } : {}),
    ...(radius !== undefined ? { radius } : {}),
    ...(halfAngle !== undefined ? { halfAngle } : {}),
    ...(span ? { span } : {}),
    ...(length !== undefined ? { length } : {}),
    ...(outer !== undefined ? { outer } : {}),
    ...(cutId ? { assemblyCutId: cutId } : {}),
  };
}

/**
 * Captures `MateTopoKeyV2` snapshots for all active mate endpoints in `doc` (`${mate.id}:a`, `${mate.id}:b`,
 * plus `${partId}::${faceKey}`).
 */
export function captureAssemblyMateTopoKeysV2(doc: StudioDoc): Record<string, MateTopoKeyV2> {
  const lookup = tablesFor(doc);
  const out: Record<string, MateTopoKeyV2> = {};
  for (const mate of doc.mates ?? []) {
    for (const end of ['a', 'b'] as const) {
      const ref = mate[end];
      const face = lookup(ref.part)?.[ref.face];
      if (!face) continue;
      const tk = buildMateTopoKeyV2(ref.part, ref.face, face);
      out[`${mate.id}:${end}`] = tk;
      out[`${ref.part}::${ref.face}`] = tk;
    }
  }
  return out;
}

function isFaceCompatibleWithMate(
  candidate: MateFace,
  mateKind: MateKind,
  end: 'a' | 'b',
  peerFace?: MateFace,
): boolean {
  if (
    mateKind === 'fastened'
    || mateKind === 'lock'
    || mateKind === 'ball'
    || mateKind === 'universal'
    || mateKind === 'cylindrical'
  ) {
    if (mateKind === 'cylindrical' || mateKind === 'universal') {
      return (
        candidate.kind === 'cylinder'
        || candidate.kind === 'cone'
        || candidate.kind === 'circle'
        || candidate.kind === 'line'
        || candidate.kind === 'plane'
      );
    }
    return true;
  }
  if (mateKind === 'gear' || mateKind === 'screw') {
    return candidate.kind === 'cylinder' || candidate.kind === 'cone' || candidate.kind === 'circle' || candidate.kind === 'line';
  }
  if (mateKind === 'rack-pinion') {
    if (end === 'a') {
      return candidate.kind === 'cylinder' || candidate.kind === 'cone' || candidate.kind === 'circle' || candidate.kind === 'line';
    }
    return candidate.kind === 'plane' || candidate.kind === 'line' || candidate.kind === 'cylinder';
  }
  if (peerFace) {
    const allowed = end === 'a' ? kindsFor(candidate, peerFace) : kindsFor(peerFace, candidate);
    if (allowed.includes(mateKind)) return true;
  }
  switch (mateKind) {
    case 'coincident':
      return candidate.kind === 'plane' || candidate.kind === 'line';
    case 'distance':
    case 'angle':
      return candidate.kind === 'plane';
    case 'concentric':
      return (
        candidate.kind === 'cylinder'
        || candidate.kind === 'cone'
        || candidate.kind === 'circle'
        || candidate.kind === 'line'
        || candidate.kind === 'sphere'
      );
    case 'tangent':
      return candidate.kind === 'plane' || candidate.kind === 'cylinder' || candidate.kind === 'sphere';
    case 'slot':
      return end === 'a'
        ? candidate.kind === 'slot' || candidate.kind === 'line' || candidate.kind === 'circle'
        : candidate.kind === 'cylinder' || candidate.kind === 'cone' || candidate.kind === 'circle' || candidate.kind === 'line';
    case 'path':
      return end === 'a'
        ? candidate.kind === 'line' || candidate.kind === 'circle' || candidate.kind === 'curve' || candidate.kind === 'slot'
        : true;
    case 'cam':
      return end === 'b' ? candidate.kind === 'plane' : candidate.kind !== 'curve' && candidate.kind !== 'slot';
    default:
      return true;
  }
}

/**
 * Computes non-negative analytic geometric dissimilarity between a prior `MateFace` (or `MateTopoKeyV2`)
 * and a candidate `MateFace`. Returns `Infinity` when surface kinds or directions violate `maxTiltCos`.
 */
function scoreGeometricDissimilarity(
  priorFace: MateFace | undefined,
  priorTk: MateTopoKeyV2 | undefined,
  candKey: string,
  cand: MateFace,
  maxTiltCos: number,
): number {
  const expectedKind = priorFace?.kind ?? priorTk?.surfaceKind;
  if (expectedKind && cand.kind !== expectedKind) return Infinity;

  const candDir = directionOfFace(cand);
  const oldDir = priorFace ? directionOfFace(priorFace) : priorTk?.normalOrAxis;
  let dirPenalty = 0;

  if (oldDir && candDir) {
    const rawDot = dot3(oldDir, candDir);
    const align = cand.kind === 'plane' || cand.kind === 'cone' ? rawDot : Math.abs(rawDot);
    if (align < maxTiltCos) return Infinity;
    dirPenalty = (1 - Math.min(1, align)) * 25;
  }

  const oldOrigin = priorFace?.point ?? priorTk?.origin;
  const oldCentroid =
    priorFace?.kind === 'plane' && priorFace.centre
      ? priorFace.centre
      : priorTk?.centroid ?? oldOrigin;

  if (cand.kind === 'plane') {
    const refPt = oldCentroid ?? oldOrigin ?? cand.point;
    const candPt = cand.centre ?? cand.point;
    const n = oldDir ?? cand.normal;
    const planeOffset = Math.abs(
      (cand.point[0] - refPt[0]) * n[0]
      + (cand.point[1] - refPt[1]) * n[1]
      + (cand.point[2] - refPt[2]) * n[2],
    );
    const lateral = dist3(refPt, candPt);
    // Allow thickness/dimension growth along normal with mild penalty while heavily penalizing lateral jump
    return dirPenalty + planeOffset * 0.035 + lateral * 0.015;
  }

  if (cand.kind === 'cylinder') {
    const refPt = oldOrigin ?? cand.point;
    const ax = oldDir ?? cand.axis;
    const d = [cand.point[0] - refPt[0], cand.point[1] - refPt[1], cand.point[2] - refPt[2]];
    const axial = dot3(d, ax);
    const radial = Math.hypot(
      d[0] - axial * ax[0],
      d[1] - axial * ax[1],
      d[2] - axial * ax[2],
    );
    const oldR = priorFace?.kind === 'cylinder' ? priorFace.radius : priorTk?.radius ?? cand.radius;
    const rDiff = Math.abs(cand.radius - oldR);
    const oldOuter = priorFace?.kind === 'cylinder' ? priorFace.outer : priorTk?.outer;
    const outerPenalty = oldOuter !== undefined && oldOuter !== cand.outer ? 4.0 : 0;
    return dirPenalty + outerPenalty + radial * 0.18 + rDiff * 0.22 + Math.abs(axial) * 0.01;
  }

  if (cand.kind === 'sphere') {
    const refPt = oldOrigin ?? cand.point;
    const oldR = priorFace?.kind === 'sphere' ? priorFace.radius : priorTk?.radius ?? cand.radius;
    return dist3(refPt, cand.point) * 0.15 + Math.abs(cand.radius - oldR) * 0.25;
  }

  if (cand.kind === 'cone') {
    const refPt = oldOrigin ?? cand.point;
    const oldHalf = priorFace?.kind === 'cone' ? priorFace.half : priorTk?.halfAngle ?? cand.half;
    return dirPenalty + dist3(refPt, cand.point) * 0.1 + Math.abs(cand.half - oldHalf) * 8;
  }

  if (cand.kind === 'circle') {
    const refPt = oldOrigin ?? cand.point;
    const oldR = priorFace?.kind === 'circle' ? priorFace.radius : priorTk?.radius ?? cand.radius;
    return dirPenalty + dist3(refPt, cand.point) * 0.15 + Math.abs(cand.radius - oldR) * 0.25;
  }

  const refPt = oldOrigin ?? cand.point;
  const suffixBonus =
    priorTk && parseAssemblyCutPrefix(priorTk.faceKey).suffix === parseAssemblyCutPrefix(candKey).suffix
      ? 0
      : 0.05;
  return dirPenalty + dist3(refPt, cand.point) * 0.08 + suffixBonus;
}

const scoreToConfidence = (distanceScore: number): number => {
  if (!Number.isFinite(distanceScore) || distanceScore < 0) return 0;
  return Math.round((1 / (1 + distanceScore)) * 1e4) / 1e4;
};

/**
 * Runs 3-stage TopoKey v2 rematching for a single mate endpoint `(partId, oldFaceKey)`.
 */
export function rematchMateReferenceV2(params: {
  readonly mateId: string;
  readonly mateKind: MateKind;
  readonly end: 'a' | 'b';
  readonly partId: string;
  readonly oldFaceKey: string;
  readonly oldTable?: FaceTable;
  readonly newTable?: FaceTable;
  readonly peerFace?: MateFace;
  readonly priorTopoKey?: MateTopoKeyV2;
  readonly options?: RematchAssemblyMatesOptions;
}): MateReferenceRematchReport {
  const {
    mateId,
    mateKind,
    end,
    partId,
    oldFaceKey,
    oldTable,
    newTable,
    peerFace,
    options,
  } = params;
  const minConfidence = options?.minConfidence ?? 0.68;
  const minMargin = options?.minConfidenceMargin ?? 0.06;
  const maxTiltDeg = options?.maxTiltDeg ?? 15;
  const maxTiltCos = Math.cos((maxTiltDeg * Math.PI) / 180);

  const oldFace = oldTable?.[oldFaceKey];
  const priorTk =
    params.priorTopoKey
    ?? (oldFace ? buildMateTopoKeyV2(partId, oldFaceKey, oldFace) : undefined);

  if (!newTable) {
    return {
      mateId,
      mateKind,
      end,
      partId,
      oldFaceKey,
      newFaceKey: null,
      status: 'broken',
      confidence: 0,
      topCandidates: [],
      diagnostic: `Target occurrence "${partId}" is missing from the evaluated assembly.`,
    };
  }

  // Deduplicate raw positional `n<idx>.<suffix>` aliases that duplicate a promoted `assembly-cut:<cutId>.<suffix>` face (#5267).
  const promotedCutEntries: { readonly suffix: string; readonly face: MateFace }[] = [];
  for (const [k, f] of Object.entries(newTable)) {
    const parsed = parseAssemblyCutPrefix(stripFragmentSuffix(k));
    if (parsed.cutId) promotedCutEntries.push({ suffix: parsed.suffix, face: f });
  }
  const isDuplicateRawCutAlias = (candKey: string, candFace: MateFace): boolean => {
    if (!/^n\d+\./.test(candKey)) return false;
    const suffix = parseAssemblyCutPrefix(stripFragmentSuffix(candKey)).suffix;
    for (const p of promotedCutEntries) {
      if (p.suffix !== suffix || p.face.kind !== candFace.kind) continue;
      if (dist3(p.face.point, candFace.point) > 1e-4) continue;
      const d1 = directionOfFace(p.face);
      const d2 = directionOfFace(candFace);
      if (d1 && d2 && Math.abs(dot3(d1, d2)) < 1 - 1e-5) continue;
      if (
        (p.face.kind === 'cylinder' && candFace.kind === 'cylinder' && Math.abs(p.face.radius - candFace.radius) > 1e-4)
        || (p.face.kind === 'circle' && candFace.kind === 'circle' && Math.abs(p.face.radius - candFace.radius) > 1e-4)
      ) {
        continue;
      }
      return true;
    }
    return false;
  };

  // Stage 1: Exact persistent face/TopoKey ID check
  // Guard positional `n<idx>.*` keys against deleted-feature index-shift hijacking (#5267).
  const isPositionalOldKey = /^n\d+\./.test(oldFaceKey);
  if (Object.prototype.hasOwnProperty.call(newTable, oldFaceKey)) {
    const exactFace = newTable[oldFaceKey];
    if (isFaceCompatibleWithMate(exactFace, mateKind, end, peerFace)) {
      const dist = priorTk || oldFace
        ? scoreGeometricDissimilarity(oldFace, priorTk, oldFaceKey, exactFace, maxTiltCos)
        : 0;
      const stage1Allowed =
        Number.isFinite(dist)
        && (!isPositionalOldKey || !(priorTk || oldFace) || scoreToConfidence(dist * 0.25) >= minConfidence);
      if (stage1Allowed) {
        const tk = buildMateTopoKeyV2(partId, oldFaceKey, exactFace);
        return {
          mateId,
          mateKind,
          end,
          partId,
          oldFaceKey,
          newFaceKey: oldFaceKey,
          status: 'preserved',
          stage: 'exact-id',
          confidence: 1,
          topCandidates: [
            {
              faceKey: oldFaceKey,
              topoKey: tk.topoKey,
              surfaceKind: exactFace.kind,
              stage: 'exact-id',
              confidence: 1,
              distanceScore: 0,
              reason: 'Exact persistent face key preserved with compatible surface geometry.',
            },
          ],
        };
      }
    }
  }

  // Stage 2: Evolution lineage & deterministic TopoKey v2 signature matching
  // (a) Assembly Cut promotion (`n<idx>.<side>` <-> `assembly-cut:<cutId>.<side>`) and split-face fragment (`#1`, `#2`)
  const strippedOld = stripFragmentSuffix(oldFaceKey);
  const oldCutParsed = parseAssemblyCutPrefix(strippedOld);
  const stage2Matches: MateRematchCandidate[] = [];

  for (const [candKey, candFace] of Object.entries(newTable)) {
    if (candKey.startsWith('origin:')) continue;
    if (isDuplicateRawCutAlias(candKey, candFace)) continue;
    if (!isFaceCompatibleWithMate(candFace, mateKind, end, peerFace)) continue;
    const strippedCand = stripFragmentSuffix(candKey);
    const candCutParsed = parseAssemblyCutPrefix(strippedCand);
    const candTk = buildMateTopoKeyV2(partId, candKey, candFace);

    const isFragmentLineage =
      strippedCand === strippedOld && candKey !== oldFaceKey;
    const isAssemblyCutPromotion =
      Boolean(candCutParsed.cutId)
      && candCutParsed.suffix === oldCutParsed.suffix
      && (!oldCutParsed.cutId || oldCutParsed.cutId === candCutParsed.cutId);
    const isExplicitCutIdMatch =
      Boolean(oldCutParsed.cutId) && Boolean(candCutParsed.cutId) && oldCutParsed.cutId === candCutParsed.cutId;
    const isDigestSignatureMatch =
      priorTk !== undefined && candTk.digest === priorTk.digest;

    if (!isFragmentLineage && !isAssemblyCutPromotion && !isDigestSignatureMatch) continue;

    const dist =
      priorTk || oldFace
        ? scoreGeometricDissimilarity(oldFace, priorTk, candKey, candFace, maxTiltCos)
        : 0.02;
    if (!Number.isFinite(dist)) continue;

    // Gate non-explicit-ID Stage 2 matches on spatially decayed confidence without unconditional floors (#5267).
    const rawConf = isExplicitCutIdMatch
      ? Math.max(0.92, scoreToConfidence(dist * 0.25))
      : isAssemblyCutPromotion
        ? scoreToConfidence(dist * 0.35)
        : isFragmentLineage
          ? scoreToConfidence(dist * 0.4)
          : scoreToConfidence(dist * 0.75);
    const confidence = Math.min(0.99, Math.round(rawConf * 1e4) / 1e4);
    stage2Matches.push({
      faceKey: candKey,
      topoKey: candTk.topoKey,
      surfaceKind: candFace.kind,
      stage: 'evolution-signature',
      confidence,
      distanceScore: Math.round(dist * 1e6) / 1e6,
      reason: isAssemblyCutPromotion
        ? `Promoted to deterministic Assembly Cut TopoKey (${candKey}).`
        : isFragmentLineage
          ? `Matched split-face evolution fragment (${candKey}).`
          : `Matched invariant TopoKey v2 semantic signature (${candTk.digest}).`,
    });
  }

  stage2Matches.sort((a, b) => b.confidence - a.confidence || a.distanceScore - b.distanceScore);
  if (
    stage2Matches.length > 0
    && stage2Matches[0].confidence >= minConfidence
    && (
      stage2Matches.length === 1
      || stage2Matches[0].distanceScore + 0.05 < stage2Matches[1].distanceScore
    )
  ) {
    const winner = stage2Matches[0];
    return {
      mateId,
      mateKind,
      end,
      partId,
      oldFaceKey,
      newFaceKey: winner.faceKey,
      status: winner.faceKey === oldFaceKey ? 'preserved' : 'retargeted',
      stage: 'evolution-signature',
      confidence: winner.confidence,
      topCandidates: stage2Matches.slice(0, 3),
    };
  }

  // Stage 3: Analytic geometric proximity scoring across all MateKind-compatible faces
  const proximityCandidates: MateRematchCandidate[] = [];
  if (oldFace || priorTk) {
    for (const [candKey, candFace] of Object.entries(newTable)) {
      if (candKey.startsWith('origin:')) continue;
      if (isDuplicateRawCutAlias(candKey, candFace)) continue;
      if (!isFaceCompatibleWithMate(candFace, mateKind, end, peerFace)) continue;
      const dist = scoreGeometricDissimilarity(oldFace, priorTk, candKey, candFace, maxTiltCos);
      if (!Number.isFinite(dist)) continue;
      const candTk = buildMateTopoKeyV2(partId, candKey, candFace);
      const confidence = scoreToConfidence(dist);
      proximityCandidates.push({
        faceKey: candKey,
        topoKey: candTk.topoKey,
        surfaceKind: candFace.kind,
        stage: 'geometric-proximity',
        confidence,
        distanceScore: Math.round(dist * 1e6) / 1e6,
        reason: `Analytic ${candFace.kind} proximity score=${dist.toFixed(4)} (confidence=${confidence.toFixed(2)}).`,
      });
    }
  } else {
    // No prior geometry snapshot available: rank MateKind-compatible non-origin faces with low confidence for review
    for (const [candKey, candFace] of Object.entries(newTable)) {
      if (candKey.startsWith('origin:')) continue;
      if (!isFaceCompatibleWithMate(candFace, mateKind, end, peerFace)) continue;
      const candTk = buildMateTopoKeyV2(partId, candKey, candFace);
      proximityCandidates.push({
        faceKey: candKey,
        topoKey: candTk.topoKey,
        surfaceKind: candFace.kind,
        stage: 'geometric-proximity',
        confidence: 0.35,
        distanceScore: 1.8571,
        reason: `Compatible ${candFace.kind} candidate (prior face geometry unavailable).`,
      });
    }
  }

  // Merge any ambiguous Stage 2 candidates with Stage 3 candidates, keeping highest confidence per faceKey
  const byKey = new Map<string, MateRematchCandidate>();
  for (const c of [...stage2Matches, ...proximityCandidates]) {
    const prev = byKey.get(c.faceKey);
    if (!prev || c.confidence > prev.confidence) byKey.set(c.faceKey, c);
  }
  const ranked = [...byKey.values()].sort(
    (a, b) => b.confidence - a.confidence || a.distanceScore - b.distanceScore || a.faceKey.localeCompare(b.faceKey),
  );
  const top3 = ranked.slice(0, 3);

  if ((oldFace || priorTk) && top3.length > 0) {
    const best = top3[0];
    const second = top3[1];
    const clearWinner =
      best.confidence >= minConfidence
      && (!second || best.confidence - second.confidence >= minMargin || second.distanceScore >= best.distanceScore * 1.5);
    if (clearWinner) {
      return {
        mateId,
        mateKind,
        end,
        partId,
        oldFaceKey,
        newFaceKey: best.faceKey,
        status: best.faceKey === oldFaceKey ? 'preserved' : 'retargeted',
        stage: best.stage,
        confidence: best.confidence,
        topCandidates: top3,
      };
    }
  }

  const reason =
    top3.length === 0
      ? `No ${mateKind}-compatible face matched "${oldFaceKey}" on part "${partId}".`
      : `Ambiguous or low-confidence rematch for "${oldFaceKey}" on part "${partId}" (top candidate "${top3[0].faceKey}" at confidence ${top3[0].confidence.toFixed(2)}).`;

  return {
    mateId,
    mateKind,
    end,
    partId,
    oldFaceKey,
    newFaceKey: null,
    status: 'broken',
    confidence: top3[0]?.confidence ?? 0,
    topCandidates: top3,
    diagnostic: reason,
  };
}

function mateFaceToSig(f: MateFace): Sig {
  if (f.kind === 'plane') return toSig({ kind: 'plane', at: f.point, dir: f.normal, size: 0 });
  if (f.kind === 'sphere') return toSig({ kind: f.outer ? 'sphere' : 'socket', at: f.point, dir: null, size: 0, radius: f.radius });
  if (f.kind === 'curve') return toSig({ kind: f.closed ? 'curve-closed' : 'curve', at: f.point, dir: null, size: f.length });
  const a = f.axis;
  const k = Math.abs(a[0]) > 1e-12 ? 0 : Math.abs(a[1]) > 1e-12 ? 1 : 2;
  const s = a[k] < 0 ? -1 : 1;
  const d: Vec3 = [a[0] * s, a[1] * s, a[2] * s];
  if (f.kind === 'slot') {
    return toSig({
      kind: f.slotKind === 'arc' ? 'slot-arc' : 'slot-straight',
      at: [(f.point[0] + f.end[0]) / 2, (f.point[1] + f.end[1]) / 2, (f.point[2] + f.end[2]) / 2],
      dir: d,
      size: f.length,
      radius: f.radius,
    });
  }
  if (f.kind === 'cone') return toSig({ kind: f.outer ? 'cone' : 'cone-seat', at: f.point, dir: f.axis, size: 0, radius: f.half });
  if (f.kind === 'line') {
    return toSig({
      kind: 'edge-line',
      at: [f.point[0] + (a[0] * f.length) / 2, f.point[1] + (a[1] * f.length) / 2, f.point[2] + (a[2] * f.length) / 2],
      dir: d,
      size: f.length,
    });
  }
  if (f.kind === 'circle') return toSig({ kind: 'edge-circle', at: f.point, dir: d, size: 0, radius: f.radius });
  return toSig({ kind: f.outer ? 'cylinder' : 'bore', at: f.point, dir: d, size: 0, radius: f.radius });
}

function updateMateRefWithSig(
  ref: MateRef,
  rep: MateReferenceRematchReport,
  newTable: FaceTable | undefined,
): MateRef {
  if (rep.status === 'broken' || !rep.newFaceKey) return ref;
  const faceChanged = rep.newFaceKey !== ref.face;
  const liveFace = newTable?.[rep.newFaceKey];
  const nextSig = ref.sig !== undefined && liveFace ? mateFaceToSig(liveFace) : ref.sig;
  const sigChanged = nextSig !== undefined && JSON.stringify(nextSig) !== JSON.stringify(ref.sig);
  if (!faceChanged && !sigChanged) return ref;
  return {
    ...ref,
    face: rep.newFaceKey,
    ...(nextSig !== undefined ? { sig: nextSig } : {}),
  };
}

/**
 * Rematches all assembly mate references between `beforeDoc` (or `options.priorTopoKeys`) and `afterDoc`
 * using the 3-stage TopoKey v2 pipeline, re-solving valid mates and emitting Top-3 candidate diagnostics
 * for any broken reference.
 */
export function rematchAssemblyMatesV2(
  beforeDoc: StudioDoc | null,
  afterDoc: StudioDoc,
  options: RematchAssemblyMatesOptions = {},
): RematchAssemblyMatesResult {
  const oldLookup = beforeDoc ? tablesFor(beforeDoc) : undefined;
  const newLookup = tablesFor(afterDoc);
  const priorMap = options.priorTopoKeys ?? (beforeDoc ? captureAssemblyMateTopoKeysV2(beforeDoc) : {});
  const keepBroken = options.keepBrokenMates ?? true;

  const reports: MateReferenceRematchReport[] = [];
  const brokenDiagnostics: BrokenMateReferenceDiagnostic[] = [];
  const nextMates: Mate[] = [];
  const brokenMateIds = new Set<string>();

  let preservedCount = 0;
  let retargetedCount = 0;
  let brokenCount = 0;

  for (const mate of afterDoc.mates ?? []) {
    const oldTableA = oldLookup?.(mate.a.part);
    const oldTableB = oldLookup?.(mate.b.part);
    const newTableA = newLookup(mate.a.part);
    const newTableB = newLookup(mate.b.part);

    const peerForA = newTableB?.[mate.b.face] ?? oldTableB?.[mate.b.face];
    const repA = rematchMateReferenceV2({
      mateId: mate.id,
      mateKind: mate.kind,
      end: 'a',
      partId: mate.a.part,
      oldFaceKey: mate.a.face,
      oldTable: oldTableA,
      newTable: newTableA,
      peerFace: peerForA,
      priorTopoKey: priorMap[`${mate.id}:a`] ?? priorMap[`${mate.a.part}::${mate.a.face}`],
      options,
    });
    reports.push(repA);

    const resolvedFaceA = repA.newFaceKey ? newTableA?.[repA.newFaceKey] : oldTableA?.[mate.a.face];
    const repB = rematchMateReferenceV2({
      mateId: mate.id,
      mateKind: mate.kind,
      end: 'b',
      partId: mate.b.part,
      oldFaceKey: mate.b.face,
      oldTable: oldTableB,
      newTable: newTableB,
      peerFace: resolvedFaceA,
      priorTopoKey: priorMap[`${mate.id}:b`] ?? priorMap[`${mate.b.part}::${mate.b.face}`],
      options,
    });
    reports.push(repB);

    const bothSidesBroken = repA.status === 'broken' && repB.status === 'broken';
    for (const rep of [repA, repB]) {
      if (rep.status === 'preserved') preservedCount++;
      else if (rep.status === 'retargeted') retargetedCount++;
      else {
        brokenCount++;
        brokenMateIds.add(mate.id);
        const tk =
          priorMap[`${mate.id}:${rep.end}`]
          ?? priorMap[`${rep.partId}::${rep.oldFaceKey}`];
        const baseReason = rep.diagnostic ?? `Unable to rematch "${rep.oldFaceKey}" on "${rep.partId}".`;
        brokenDiagnostics.push({
          code: 'ASM_TNP_BROKEN_REFERENCE',
          mateId: mate.id,
          mateKind: mate.kind,
          end: rep.end,
          partId: rep.partId,
          brokenFaceKey: rep.oldFaceKey,
          ...(tk ? { brokenTopoKey: tk.topoKey } : {}),
          ...(bothSidesBroken ? { bothSidesBroken: true } : {}),
          reason: bothSidesBroken
            ? `${baseReason} Both mate ends ("${mate.a.part}:${mate.a.face}" and "${mate.b.part}:${mate.b.face}") broke simultaneously without a live peer anchor.`
            : baseReason,
          topCandidates: rep.topCandidates,
        });
      }
    }

    if (repA.status !== 'broken' && repB.status !== 'broken' && repA.newFaceKey && repB.newFaceKey) {
      const nextA = updateMateRefWithSig(mate.a, repA, newTableA);
      const nextB = updateMateRefWithSig(mate.b, repB, newTableB);
      nextMates.push(nextA === mate.a && nextB === mate.b ? mate : { ...mate, a: nextA, b: nextB });
    } else if (keepBroken) {
      const nextA = updateMateRefWithSig(mate.a, repA, newTableA);
      const nextB = updateMateRefWithSig(mate.b, repB, newTableB);
      nextMates.push(nextA === mate.a && nextB === mate.b ? mate : { ...mate, a: nextA, b: nextB });
    }
  }

  const candidateDoc: StudioDoc = {
    ...afterDoc,
    ...(afterDoc.mates !== undefined ? { mates: nextMates } : {}),
  };
  const validIds = new Set(nextMates.filter(m => !brokenMateIds.has(m.id)).map(m => m.id));
  const solved =
    brokenMateIds.size > 0
      ? solveDoc(candidateDoc, afterDoc.instances, validIds)
      : solveDoc(candidateDoc, afterDoc.instances);

  const totalReferences = preservedCount + retargetedCount + brokenCount;
  const retentionRate = totalReferences === 0 ? 1 : (preservedCount + retargetedCount) / totalReferences;

  return {
    doc: solved.doc,
    reports,
    brokenDiagnostics,
    solveProblems: solved.problems,
    totalReferences,
    preservedCount,
    retargetedCount,
    brokenCount,
    retentionRate,
  };
}
