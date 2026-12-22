// #1563: Real B-Rep TNP v3 Revision Diff, Face-Anchored 3D Review Pin Rebinding & Visual Diff SVG Overlay.
import type { Brep, BrepFace } from '../brep/brep-core.js';
import { checkBrep } from '../brep/brep-check-internal.js';
import { booleanAnalytic } from '../brep/analytic-boolean.js';
import {
  captureEntitySignature,
  resolveEntityV3,
  type BrepFaceSignature,
} from '../brep/brep-lineage.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { tessellateBrep, type BrepMesh } from '../brep/brep-tessellate.js';
import {
  reconcileMergedFeatureGraph,
  resolveReviewPinWithLineage,
  type CrdtFeatureEntry,
  type FaceAnchoredReviewPin,
  type FeatureGraphCrdt,
  type FeatureGraphReconciliationReport,
  type ReconcileFeatureGraphOptions,
  type ResolvedReviewPinWithLineage,
  type TnpRefResolutionResult,
} from '../document/crdt-collab.js';

export interface BrepFaceDiffEntry {
  readonly faceId: string;
  readonly faceName: string;
  readonly status: 'added' | 'removed' | 'modified' | 'unchanged';
  readonly matchedBeforeFaceId?: string;
  readonly centroidMM: readonly [number, number, number];
  readonly centroidShiftMM: number;
  readonly areaBeforeMM2: number;
  readonly areaAfterMM2: number;
}

export interface BrepRevisionDiffReport {
  readonly faces: readonly BrepFaceDiffEntry[];
  readonly addedFaceIds: readonly string[];
  readonly removedFaceIds: readonly string[];
  readonly modifiedFaceIds: readonly string[];
  readonly unchangedFaceIds: readonly string[];
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly addedVolumeMM3: number;
  readonly removedVolumeMM3: number;
  readonly brepHashAfter: string;
}

export interface TnpAnchoredReviewPin extends FaceAnchoredReviewPin {
  readonly faceId: string;
  readonly signature: BrepFaceSignature;
}

export interface TnpReboundPinResult {
  readonly pin: TnpAnchoredReviewPin;
  readonly status: 'resolved' | 'split' | 'lost';
  readonly attached: boolean;
  readonly confidence: number;
  readonly previousPositionMM: readonly [number, number, number];
  readonly displacementMM: number;
}

function safeVol(brep: Brep): number {
  try {
    return brepMassProperties(brep, 1).volume;
  } catch {
    return 0;
  }
}

function stableFaceLabel(f: BrepFace): string {
  return f.name ?? (f.id.split('/').pop() ?? f.id);
}

function captureFaceSig(brep: Brep, faceId: string): BrepFaceSignature | null {
  const sig = captureEntitySignature(brep, faceId, 'face');
  return sig && sig.kind === 'face' ? sig : null;
}

function computeFaceAreasFromMesh(mesh: BrepMesh): Map<string, number> {
  const areas = new Map<string, number>();
  const pos = mesh.positions;
  const idx = mesh.indices;
  for (const mf of mesh.faces) {
    let area = 0;
    for (let k = mf.indexOffset; k < mf.indexOffset + mf.indexCount; k += 3) {
      const i0 = idx[k] * 3, i1 = idx[k + 1] * 3, i2 = idx[k + 2] * 3;
      const ax = pos[i1] - pos[i0], ay = pos[i1 + 1] - pos[i0 + 1], az = pos[i1 + 2] - pos[i0 + 2];
      const bx = pos[i2] - pos[i0], by = pos[i2 + 1] - pos[i0 + 1], bz = pos[i2 + 2] - pos[i0 + 2];
      const cx = ay * bz - az * by;
      const cy = az * bx - ax * bz;
      const cz = ax * by - ay * bx;
      area += 0.5 * Math.hypot(cx, cy, cz);
    }
    areas.set(mf.faceId, (areas.get(mf.faceId) ?? 0) + area);
  }
  return areas;
}

/** Deterministic geometric digest for a B-Rep solid (volume, face count, sorted face centroids & areas). */
export function computeBrepFingerprint(brep: Brep): string {
  const vol = safeVol(brep);
  const areas = computeFaceAreasFromMesh(tessellateBrep(brep));
  const sigs = brep.faces.map(f => {
    const s = captureFaceSig(brep, f.id);
    const area = areas.get(f.id) ?? 0;
    return [
      s?.surfaceKind ?? 'unknown',
      ...(s ? s.centroid.map((v: number) => Math.round(v * 1000)) : [0, 0, 0]),
      Math.round(area * 100),
    ];
  }).sort((a, b) => String(a).localeCompare(String(b)));
  const payload = JSON.stringify({ v: Math.round(vol * 1000), n: brep.faces.length, sigs });
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < payload.length; i++) {
    h ^= BigInt(payload.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, '0');
}

function matchFaceAcrossRevisions(
  beforeBrep: Brep,
  afterBrep: Brep,
  beforeFace: BrepFace,
  bSig: BrepFaceSignature,
  afterSigs: ReadonlyMap<string, BrepFaceSignature>,
  excludeIds?: ReadonlySet<string>,
): { readonly targets: readonly string[]; readonly confidence: number } {
  const usable = (ids: readonly string[]) => ids.filter(tid => afterSigs.has(tid) && !(excludeIds?.has(tid)));

  // Tier 1: Direct TNP v3 lineage resolution (same operation chain or face split)
  const res = resolveEntityV3(beforeBrep, afterBrep, beforeFace.id, { kind: 'face', signature: bSig });
  const isHit = res.status === 'unique' || res.status === 'disambiguated' || res.status === 'recovered';
  const lineageTargets = usable(isHit && res.target ? [res.target] : res.targets);
  if (lineageTargets.length > 0) {
    return { targets: lineageTargets, confidence: Math.max(0.85, res.confidence) };
  }

  // Tier 2: Semantic TNP face-name match across independent branch/CRDT rebuilds (exact or split prefix)
  if (beforeFace.name) {
    const baseName = beforeFace.name.split('#')[0];
    const exactMatches = usable(afterBrep.faces.filter(f => f.name === beforeFace.name).map(f => f.id));
    if (exactMatches.length > 0) return { targets: exactMatches, confidence: 0.96 };
    const splitMatches = usable(
      afterBrep.faces.filter(f => f.name && f.name.split('#')[0] === baseName).map(f => f.id),
    );
    if (splitMatches.length > 0) return { targets: splitMatches, confidence: 0.92 };
  }

  // Tier 3: Scale-invariant geometric signature match (surfaceKind + normal + normalized relativeCentroid)
  let bestId: string | null = null;
  let bestScore = -1;
  for (const af of afterBrep.faces) {
    if (excludeIds?.has(af.id)) continue;
    const aSig = afterSigs.get(af.id);
    if (!aSig) continue;
    if (bSig.surfaceKind && aSig.surfaceKind && bSig.surfaceKind !== aSig.surfaceKind) continue;
    if (bSig.normal && aSig.normal) {
      const nd = bSig.normal[0] * aSig.normal[0] + bSig.normal[1] * aSig.normal[1] + bSig.normal[2] * aSig.normal[2];
      if (nd < 0.98) continue;
    }
    const rB = bSig.relativeCentroid ?? bSig.centroid;
    const rA = aSig.relativeCentroid ?? aSig.centroid;
    const relDist = Math.hypot(rA[0] - rB[0], rA[1] - rB[1], rA[2] - rB[2]);
    if (relDist > 0.25) continue;
    const score = 1 - relDist;
    if (score > bestScore) {
      bestScore = score;
      bestId = af.id;
    }
  }
  if (bestId) {
    return { targets: [bestId], confidence: +Math.max(0.75, bestScore).toFixed(3) };
  }
  return { targets: [], confidence: 0 };
}

/**
 * Compares two real B-Rep solid revisions using TNP v3 face lineage (`resolveEntityV3`), semantic
 * face names, and scale-invariant face signatures, plus analytic Boolean volume difference.
 */
export function computeBrepRevisionDiff(
  beforeBrep: Brep,
  afterBrep: Brep,
  tolMM = 1e-2,
): BrepRevisionDiffReport {
  const beforeAreas = computeFaceAreasFromMesh(tessellateBrep(beforeBrep));
  const afterAreas = computeFaceAreasFromMesh(tessellateBrep(afterBrep));

  const beforeSigs = new Map<string, BrepFaceSignature>();
  for (const f of beforeBrep.faces) {
    const s = captureFaceSig(beforeBrep, f.id);
    if (s) beforeSigs.set(f.id, s);
  }
  const afterSigs = new Map<string, BrepFaceSignature>();
  for (const f of afterBrep.faces) {
    const s = captureFaceSig(afterBrep, f.id);
    if (s) afterSigs.set(f.id, s);
  }

  const matchedAfter = new Set<string>();
  const faces: BrepFaceDiffEntry[] = [];
  const addedFaceIds: string[] = [];
  const removedFaceIds: string[] = [];
  const modifiedFaceIds: string[] = [];
  const unchangedFaceIds: string[] = [];

  for (const bf of beforeBrep.faces) {
    const bSig = beforeSigs.get(bf.id);
    if (!bSig) continue;
    const bArea = beforeAreas.get(bf.id) ?? 0;
    const matched = matchFaceAcrossRevisions(beforeBrep, afterBrep, bf, bSig, afterSigs, matchedAfter);
    const usable = matched.targets;

    if (usable.length === 0) {
      removedFaceIds.push(bf.id);
      faces.push({
        faceId: bf.id,
        faceName: stableFaceLabel(bf),
        status: 'removed',
        centroidMM: [...bSig.centroid] as [number, number, number],
        centroidShiftMM: 0,
        areaBeforeMM2: +bArea.toFixed(3),
        areaAfterMM2: 0,
      });
      continue;
    }

    for (const afId of usable) {
      matchedAfter.add(afId);
      const af = afterBrep.faces.find(f => f.id === afId)!;
      const aSig = afterSigs.get(afId)!;
      const aArea = afterAreas.get(afId) ?? 0;
      const shift = Math.hypot(
        aSig.centroid[0] - bSig.centroid[0],
        aSig.centroid[1] - bSig.centroid[1],
        aSig.centroid[2] - bSig.centroid[2],
      );
      const areaDiff = Math.abs(aArea - bArea);
      const isSplit = usable.length > 1;
      const isMod = isSplit || shift > tolMM || areaDiff > Math.max(tolMM, bArea * 1e-3);
      if (isMod) {
        modifiedFaceIds.push(afId);
      } else {
        unchangedFaceIds.push(afId);
      }
      faces.push({
        faceId: afId,
        faceName: stableFaceLabel(af),
        status: isMod ? 'modified' : 'unchanged',
        matchedBeforeFaceId: bf.id,
        centroidMM: [...aSig.centroid] as [number, number, number],
        centroidShiftMM: +shift.toFixed(4),
        areaBeforeMM2: +bArea.toFixed(3),
        areaAfterMM2: +aArea.toFixed(3),
      });
    }
  }

  for (const af of afterBrep.faces) {
    if (matchedAfter.has(af.id)) continue;
    const aSig = afterSigs.get(af.id);
    if (!aSig) continue;
    const aArea = afterAreas.get(af.id) ?? 0;
    addedFaceIds.push(af.id);
    faces.push({
      faceId: af.id,
      faceName: stableFaceLabel(af),
      status: 'added',
      centroidMM: [...aSig.centroid] as [number, number, number],
      centroidShiftMM: 0,
      areaBeforeMM2: 0,
      areaAfterMM2: +aArea.toFixed(3),
    });
  }

  const volBefore = safeVol(beforeBrep);
  const volAfter = safeVol(afterBrep);
  let addedVolumeMM3 = Math.max(0, volAfter - volBefore);
  let removedVolumeMM3 = Math.max(0, volBefore - volAfter);
  try {
    const addedSolid = booleanAnalytic(afterBrep, beforeBrep, 'difference', { id: 'diff_add' });
    addedVolumeMM3 = Math.max(0, safeVol(addedSolid));
  } catch {
    // Coincident/identical solid -> added volume falls back to net delta
  }
  try {
    const removedSolid = booleanAnalytic(beforeBrep, afterBrep, 'difference', { id: 'diff_rem' });
    removedVolumeMM3 = Math.max(0, safeVol(removedSolid));
  } catch {
    // Coincident/identical solid -> removed volume falls back to net delta
  }

  return {
    faces,
    addedFaceIds,
    removedFaceIds,
    modifiedFaceIds,
    unchangedFaceIds,
    volumeBeforeMM3: +volBefore.toFixed(2),
    volumeAfterMM3: +volAfter.toFixed(2),
    volumeDeltaMM3: +(volAfter - volBefore).toFixed(2),
    addedVolumeMM3: +addedVolumeMM3.toFixed(2),
    removedVolumeMM3: +removedVolumeMM3.toFixed(2),
    brepHashAfter: computeBrepFingerprint(afterBrep),
  };
}

/**
 * Anchors a 3D review pin onto a real B-Rep face by capturing its TNP v3 `BrepFaceSignature`.
 */
export function anchorReviewPinOnBrep(
  brep: Brep,
  spec: {
    readonly id: string;
    readonly faceSelector: string;
    readonly localUv?: readonly [number, number];
    readonly author: string;
    readonly comment: string;
    readonly timestampMs?: number;
  },
): TnpAnchoredReviewPin {
  const face = brep.faces.find(
    f => f.name === spec.faceSelector || f.id === spec.faceSelector || stableFaceLabel(f) === spec.faceSelector,
  );
  if (!face) {
    throw new Error(`Review pin face '${spec.faceSelector}' not found on B-Rep`);
  }
  const signature = captureFaceSig(brep, face.id);
  if (!signature) {
    throw new Error(`Unable to capture TNP v3 signature for face '${spec.faceSelector}'`);
  }
  return {
    id: spec.id,
    faceId: face.id,
    faceTnpId: stableFaceLabel(face),
    localUv: spec.localUv ?? [0.5, 0.5],
    worldPositionMM: [...signature.centroid] as [number, number, number],
    author: spec.author,
    resolved: false,
    comments: [
      {
        id: `${spec.id}_c0`,
        author: spec.author,
        text: spec.comment,
        timestampMs: spec.timestampMs ?? Date.now(),
      },
    ],
    signature,
  };
}

/**
 * Re-anchors a TNP v3 review pin after a parametric/topological B-Rep rebuild using `resolveEntityV3`.
 */
export function rebindReviewPinOnBrep(
  beforeBrep: Brep,
  afterBrep: Brep,
  pin: TnpAnchoredReviewPin,
): TnpReboundPinResult {
  const beforeFace = beforeBrep.faces.find(f => f.id === pin.faceId);
  const afterSigs = new Map<string, BrepFaceSignature>();
  for (const f of afterBrep.faces) {
    const s = captureFaceSig(afterBrep, f.id);
    if (s) afterSigs.set(f.id, s);
  }
  const matched = beforeFace
    ? matchFaceAcrossRevisions(beforeBrep, afterBrep, beforeFace, pin.signature, afterSigs)
    : { targets: [] as string[], confidence: 0 };
  const targetId = matched.targets[0];

  if (!targetId) {
    return {
      pin,
      status: 'lost',
      attached: false,
      confidence: 0,
      previousPositionMM: pin.worldPositionMM,
      displacementMM: 0,
    };
  }
  const nextFace = afterBrep.faces.find(f => f.id === targetId);
  const nextSig = nextFace ? afterSigs.get(nextFace.id) ?? null : null;
  if (!nextFace || !nextSig) {
    return {
      pin,
      status: 'lost',
      attached: false,
      confidence: 0,
      previousPositionMM: pin.worldPositionMM,
      displacementMM: 0,
    };
  }
  const nextPos: [number, number, number] = [...nextSig.centroid] as [number, number, number];
  const disp = Math.hypot(
    nextPos[0] - pin.worldPositionMM[0],
    nextPos[1] - pin.worldPositionMM[1],
    nextPos[2] - pin.worldPositionMM[2],
  );
  return {
    pin: {
      ...pin,
      faceId: nextFace.id,
      faceTnpId: stableFaceLabel(nextFace),
      worldPositionMM: nextPos,
      signature: nextSig,
    },
    status: matched.targets.length > 1 ? 'split' : 'resolved',
    attached: true,
    confidence: matched.confidence,
    previousPositionMM: pin.worldPositionMM,
    displacementMM: +disp.toFixed(3),
  };
}

/**
 * Renders a crisp isometric 3D Revision Diff & Face-Anchored Review Pin SVG overlay:
 * green = added faces, amber = modified faces, red dashed = removed faces, cyan = re-anchored pins.
 */
export function renderBrepRevisionDiffSvg(
  beforeBrep: Brep,
  afterBrep: Brep,
  diff: BrepRevisionDiffReport,
  pins: readonly TnpReboundPinResult[],
): string {
  const tessAfter = tessellateBrep(afterBrep);
  const tessBefore = tessellateBrep(beforeBrep);
  const proj = (x: number, y: number, z: number): readonly [number, number, number] => [
    (x - y) * 0.866,
    -(z + (x + y) * 0.38),
    x + y - z * 0.25,
  ];

  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  const expandBounds = (pos: Float64Array | Float32Array | number[]) => {
    for (let i = 0; i < pos.length; i += 3) {
      const [u, v] = proj(pos[i], pos[i + 1], pos[i + 2]);
      if (u < minU) minU = u; if (u > maxU) maxU = u;
      if (v < minV) minV = v; if (v > maxV) maxV = v;
    }
  };
  expandBounds(tessBefore.positions);
  expandBounds(tessAfter.positions);

  const W = 520, H = 260, pad = 26, topPad = 32, botPad = 24;
  const spanU = Math.max(1, maxU - minU), spanV = Math.max(1, maxV - minV);
  const s = Math.min((W - pad * 2) / spanU, (H - topPad - botPad) / spanV);
  const ox = pad + ((W - pad * 2) - spanU * s) * 0.5 - minU * s;
  const oy = topPad + ((H - topPad - botPad) - spanV * s) * 0.5 - minV * s;
  const to2D = (x: number, y: number, z: number): readonly [number, number, number] => {
    const [u, v, d] = proj(x, y, z);
    return [ox + u * s, oy + v * s, d];
  };

  const addedSet = new Set(diff.addedFaceIds);
  const modifiedSet = new Set(diff.modifiedFaceIds);
  const removedSet = new Set(diff.removedFaceIds);

  const drawTris: { depth: number; pts: string; fill: string; stroke: string; opacity: number; dash?: boolean }[] = [];

  for (const f of tessBefore.faces) {
    if (!removedSet.has(f.faceId)) continue;
    for (let k = f.indexOffset; k < f.indexOffset + f.indexCount; k += 3) {
      const i0 = tessBefore.indices[k] * 3;
      const i1 = tessBefore.indices[k + 1] * 3;
      const i2 = tessBefore.indices[k + 2] * 3;
      const p0 = to2D(tessBefore.positions[i0], tessBefore.positions[i0 + 1], tessBefore.positions[i0 + 2]);
      const p1 = to2D(tessBefore.positions[i1], tessBefore.positions[i1 + 1], tessBefore.positions[i1 + 2]);
      const p2 = to2D(tessBefore.positions[i2], tessBefore.positions[i2 + 1], tessBefore.positions[i2 + 2]);
      drawTris.push({
        depth: (p0[2] + p1[2] + p2[2]) / 3 - 0.5,
        pts: `${p0[0].toFixed(1)},${p0[1].toFixed(1)} ${p1[0].toFixed(1)},${p1[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`,
        fill: '#ef4444',
        stroke: '#fca5a5',
        opacity: 0.28,
        dash: true,
      });
    }
  }

  for (const f of tessAfter.faces) {
    const isAdd = addedSet.has(f.faceId);
    const isMod = modifiedSet.has(f.faceId);
    const fill = isAdd ? '#22c55e' : isMod ? '#f59e0b' : '#475569';
    const stroke = isAdd ? '#86efac' : isMod ? '#fde68a' : '#94a3b8';
    const opacity = isAdd ? 0.65 : isMod ? 0.55 : 0.35;
    for (let k = f.indexOffset; k < f.indexOffset + f.indexCount; k += 3) {
      const i0 = tessAfter.indices[k] * 3;
      const i1 = tessAfter.indices[k + 1] * 3;
      const i2 = tessAfter.indices[k + 2] * 3;
      const p0 = to2D(tessAfter.positions[i0], tessAfter.positions[i0 + 1], tessAfter.positions[i0 + 2]);
      const p1 = to2D(tessAfter.positions[i1], tessAfter.positions[i1 + 1], tessAfter.positions[i1 + 2]);
      const p2 = to2D(tessAfter.positions[i2], tessAfter.positions[i2 + 1], tessAfter.positions[i2 + 2]);
      drawTris.push({
        depth: (p0[2] + p1[2] + p2[2]) / 3,
        pts: `${p0[0].toFixed(1)},${p0[1].toFixed(1)} ${p1[0].toFixed(1)},${p1[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`,
        fill,
        stroke,
        opacity,
      });
    }
  }
  drawTris.sort((a, b) => a.depth - b.depth);

  const pinMarkup: string[] = [];
  for (const r of pins) {
    const [px0, py0] = to2D(r.previousPositionMM[0], r.previousPositionMM[1], r.previousPositionMM[2]);
    const [px1, py1] = to2D(r.pin.worldPositionMM[0], r.pin.worldPositionMM[1], r.pin.worldPositionMM[2]);
    if (r.displacementMM > 0.05) {
      pinMarkup.push(`<line x1="${px0.toFixed(1)}" y1="${py0.toFixed(1)}" x2="${px1.toFixed(1)}" y2="${py1.toFixed(1)}" stroke="#38bdf8" stroke-width="1.5" stroke-dasharray="3,2"/>`);
      pinMarkup.push(`<circle cx="${px0.toFixed(1)}" cy="${py0.toFixed(1)}" r="3" fill="none" stroke="#38bdf8" stroke-width="1"/>`);
    }
    pinMarkup.push(`<circle cx="${px1.toFixed(1)}" cy="${py1.toFixed(1)}" r="5" fill="#06b6d4" stroke="#ecfeff" stroke-width="1.5"/>`);
    pinMarkup.push(`<text x="${(px1 + 7).toFixed(1)}" y="${(py1 + 3).toFixed(1)}" fill="#e0f2fe" font-family="monospace" font-size="9">${r.pin.id} (${r.pin.author})</text>`);
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="14" y="20" fill="#f8fafc" font-family="monospace" font-size="11" font-weight="bold">3D B-REP DIFF · +${diff.addedFaceIds.length} ADD · ~${diff.modifiedFaceIds.length} MOD · -${diff.removedFaceIds.length} REM · ΔV ${diff.volumeDeltaMM3 >= 0 ? '+' : ''}${diff.volumeDeltaMM3} mm³</text>`,
    ...drawTris.map(tr => `<polygon points="${tr.pts}" fill="${tr.fill}" fill-opacity="${tr.opacity}" stroke="${tr.stroke}" stroke-width="0.5"${tr.dash ? ' stroke-dasharray="2,2"' : ''}/>`),
    ...pinMarkup,
    `<text x="14" y="${H - 8}" fill="#86efac" font-family="monospace" font-size="9">■ Added (+${diff.addedVolumeMM3} mm³)</text>`,
    `<text x="180" y="${H - 8}" fill="#fde68a" font-family="monospace" font-size="9">■ Modified</text>`,
    `<text x="270" y="${H - 8}" fill="#fca5a5" font-family="monospace" font-size="9">■ Removed (-${diff.removedVolumeMM3} mm³)</text>`,
    `<text x="${W - 14}" y="${H - 8}" fill="#38bdf8" font-family="monospace" font-size="9" text-anchor="end">● TNP v3 Pins (${pins.filter(p => p.attached).length}/${pins.length})</text>`,
    `</svg>`,
  ].join('');
}

export interface ReconcileFeatureGraphWithBrepOptions
  extends Omit<ReconcileFeatureGraphOptions<Brep>, 'checkBrep'> {
  /** Optional prior B-Rep for built-in TNP v3 lineage resolution (`resolveEntityV3`). */
  readonly beforeBrep?: Brep;
  /** Optional post-merge B-Rep for built-in TNP v3 lineage resolution (`resolveEntityV3`). */
  readonly afterBrep?: Brep;
}

export interface ReviewPinBrepLineageOptions {
  readonly beforeBrep: Brep;
  readonly afterBrep: Brep;
  readonly resolveFaceCentroid?: (
    faceTnpId: string,
    uv: readonly [number, number],
  ) => readonly [number, number, number] | null;
}

/**
 * B-Rep-integrated CRDT post-merge reconciliation (#5002): wires `resolveEntityV3` (TNP v3 lineage)
 * and `checkBrep(rebuiltBrep, { strict: true })` directly into `reconcileMergedFeatureGraph`.
 */
export function reconcileFeatureGraphWithBrep(
  featuresOrCrdt: readonly CrdtFeatureEntry[] | FeatureGraphCrdt,
  options: ReconcileFeatureGraphWithBrepOptions = {},
): FeatureGraphReconciliationReport {
  const features = Array.isArray(featuresOrCrdt)
    ? featuresOrCrdt
    : (featuresOrCrdt as FeatureGraphCrdt).getAllFeatures();
  const { beforeBrep, afterBrep, resolveTnpRef: customResolve, ...rest } = options;

  const resolveTnpRef: ReconcileFeatureGraphOptions<Brep>['resolveTnpRef'] = (ref, ctx) => {
    if (customResolve) {
      const custom = customResolve(ref, ctx);
      if (custom) return custom;
    }
    if (!beforeBrep || !afterBrep) return null;
    const v3 = resolveEntityV3(beforeBrep, afterBrep, ref, { kind: ctx.entityKind });
    if (v3.status === 'unique') {
      return {
        status: 'unique',
        resolvedId: v3.target,
        candidateIds: v3.targets,
        confidence: v3.confidence,
      } satisfies TnpRefResolutionResult;
    }
    if (v3.status === 'disambiguated' || v3.status === 'recovered') {
      return {
        status: 'disambiguated',
        resolvedId: v3.target,
        candidateIds: v3.targets,
        confidence: v3.confidence,
      } satisfies TnpRefResolutionResult;
    }
    if (v3.status === 'ambiguous') {
      return {
        status: 'ambiguous',
        resolvedId: null,
        candidateIds: v3.targets,
        confidence: v3.confidence,
        reason: `Ambiguous ${ctx.entityKind} split for "${ref}"`,
      } satisfies TnpRefResolutionResult;
    }
    if (v3.status === 'deleted') {
      return {
        status: 'deleted',
        resolvedId: null,
        candidateIds: [],
        confidence: 0,
        reason: `Referenced ${ctx.entityKind} "${ref}" was deleted in post-merge topology`,
      } satisfies TnpRefResolutionResult;
    }
    return {
      status: 'unresolved',
      resolvedId: null,
      candidateIds: [],
      confidence: 0,
      reason: `Referenced ${ctx.entityKind} "${ref}" could not be resolved in post-merge topology`,
    } satisfies TnpRefResolutionResult;
  };

  return reconcileMergedFeatureGraph<Brep>(features, {
    ...rest,
    resolveTnpRef,
    checkBrep: (brep, checkOpts) => checkBrep(brep, checkOpts),
  });
}

/**
 * Re-anchors a face-attached review pin across two B-Rep revisions using TNP v3 `resolveEntityV3`,
 * returning explicit `'unique' | 'disambiguated' | 'ambiguous' | 'deleted'` status and `candidateIds` (#5002).
 */
export function resolveReviewPinWithBrepLineage(
  pin: FaceAnchoredReviewPin,
  options: ReviewPinBrepLineageOptions,
): ResolvedReviewPinWithLineage {
  return resolveReviewPinWithLineage(pin, (faceTnpId, uv) => {
    const v3 = resolveEntityV3(options.beforeBrep, options.afterBrep, faceTnpId, { kind: 'face' });
    if (v3.status === 'deleted' || v3.status === 'missing') {
      return { status: 'deleted', candidateIds: [], confidence: 0 };
    }
    if (v3.status === 'ambiguous' || !v3.target) {
      return { status: 'ambiguous', candidateIds: v3.targets, confidence: v3.confidence };
    }
    const target = v3.target;
    const customPos = options.resolveFaceCentroid?.(target, uv);
    const sig = captureEntitySignature(options.afterBrep, target, 'face');
    const worldPositionMM = customPos
      ?? (sig && sig.kind === 'face' ? sig.centroid : undefined);
    return {
      status: v3.status === 'unique' ? 'unique' : 'disambiguated',
      resolvedFaceTnpId: target,
      worldPositionMM,
      candidateIds: v3.targets,
      confidence: v3.confidence,
    };
  });
}
