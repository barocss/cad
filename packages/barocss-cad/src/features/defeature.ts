// SolidWorks / Parasolid-style Transactional Auto-Defeature Pipeline (#2192 Item 3).
// Iteratively recognizes and removes small holes, fillets, chamfers, pockets, and bosses
// for FEA/CAE meshing, STEP lightweighting, and IP protection while honoring protected faces
// and rolling back any step that would break B-rep manifold validity.
import { checkBrep, type Brep, brepEdgeMaps } from '../brep/brep-core.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import {
  deleteFacesAndHeal,
  recognizeDirectFeatures,
  type DirectFeatureKind,
  type RecognizedDirectFeature,
} from './direct-modeling.js';
import { indexById, appendToMapArray } from '../core/kernel-ssot-utils.js';

export interface DefeatureOptions {
  readonly id?: string;
  /** Remove through/blind holes with diameter <= maxDiameter (true = remove all recognized holes). */
  readonly removeHoles?: boolean | { readonly maxDiameter?: number; readonly includeThrough?: boolean; readonly includeBlind?: boolean };
  /** Remove edge fillets with radius <= maxRadius (true = remove all recognized fillets). */
  readonly removeFillets?: boolean | { readonly maxRadius?: number };
  /** Remove chamfers with width <= maxWidth (true = remove all recognized chamfers). */
  readonly removeChamfers?: boolean | { readonly maxWidth?: number };
  /** Remove pockets with depth <= maxDepth (true = remove all recognized pockets). */
  readonly removePockets?: boolean | { readonly maxDepth?: number };
  /** Remove external bosses with diameter <= maxDiameter (true = remove all recognized bosses). */
  readonly removeBosses?: boolean | { readonly maxDiameter?: number };
  /** Face names (or base names) that MUST NOT be removed (e.g. FEA load/fixture or assembly mating faces). */
  readonly keepFaces?: readonly string[];
  /** Preview candidate removals without modifying the B-rep. */
  readonly dryRun?: boolean;
  /** Verify `checkBrep(next).valid` after each feature removal and roll back if invalid (default: true). */
  readonly preserveValidity?: boolean;
  /** Maximum removal passes to prevent infinite loops (default: 4). */
  readonly maxPasses?: number;
}

export interface DefeaturedItem {
  readonly pass: number;
  readonly kind: DirectFeatureKind;
  readonly faceNames: readonly string[];
  readonly radiusMM?: number;
  readonly diameterMM?: number;
  readonly widthMM?: number;
  readonly depthMM?: number;
  readonly volumeDeltaMM3: number;
}

export type DefeatureSkipReason =
  | 'category-disabled'
  | 'above-threshold'
  | 'protected-face'
  | 'heal-failed'
  | 'invalid-brep';

export interface DefeatureSkippedItem {
  readonly kind: DirectFeatureKind;
  readonly faceNames: readonly string[];
  readonly reason: DefeatureSkipReason;
  readonly detail?: string;
}

export interface DefeatureReport {
  readonly brep: Brep;
  readonly dryRun: boolean;
  readonly passes: number;
  readonly removed: readonly DefeaturedItem[];
  readonly skipped: readonly DefeatureSkippedItem[];
  readonly facesBefore: number;
  readonly facesAfter: number;
  readonly faceReductionPct: number;
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeChangePct: number;
  readonly valid: boolean;
}

function baseFaceName(name: string): string {
  const idx = name.lastIndexOf('#');
  return idx >= 0 && /^\d+$/.test(name.slice(idx + 1)) ? name.slice(0, idx) : name;
}

function featurePriority(kind: DirectFeatureKind): number {
  // Remove pure inner-loop holes/pockets/bosses first (O(1) topology leaving clean planar caps),
  // then outer edge fillets & chamfers; any rim-blended hole that fails pass 1 retries automatically in pass 2 (#5450).
  switch (kind) {
    case 'through-hole': return 0;
    case 'blind-hole': return 1;
    case 'pocket': return 2;
    case 'boss': return 3;
    case 'fillet': return 4;
    case 'chamfer': return 5;
  }
}

function featureSizeMetric(f: RecognizedDirectFeature): number {
  return f.radiusMM ?? f.widthMM ?? f.diameterMM ?? f.depthMM ?? 0;
}

function classifyCandidate(
  f: RecognizedDirectFeature,
  options: DefeatureOptions,
  keepExact: ReadonlySet<string>,
  keepBase: ReadonlySet<string>,
): { readonly eligible: true } | { readonly eligible: false; readonly reason: DefeatureSkipReason; readonly detail?: string } {
  for (const fn of f.faceNames) {
    if (keepExact.has(fn) || keepBase.has(baseFaceName(fn))) {
      return { eligible: false, reason: 'protected-face', detail: `face ${fn} is protected by keepFaces` };
    }
  }

  if (f.kind === 'through-hole' || f.kind === 'blind-hole') {
    const cfg = options.removeHoles;
    if (!cfg) return { eligible: false, reason: 'category-disabled' };
    if (typeof cfg === 'object') {
      if (f.kind === 'through-hole' && cfg.includeThrough === false) return { eligible: false, reason: 'category-disabled' };
      if (f.kind === 'blind-hole' && cfg.includeBlind === false) return { eligible: false, reason: 'category-disabled' };
      const d = f.diameterMM ?? (f.radiusMM !== undefined ? 2 * f.radiusMM : undefined);
      if (cfg.maxDiameter !== undefined && d !== undefined && d > cfg.maxDiameter + 1e-6) {
        return { eligible: false, reason: 'above-threshold', detail: `diameter ${+d.toFixed(4)} mm > ${cfg.maxDiameter} mm` };
      }
    }
    return { eligible: true };
  }

  if (f.kind === 'fillet') {
    const cfg = options.removeFillets;
    if (!cfg) return { eligible: false, reason: 'category-disabled' };
    if (typeof cfg === 'object' && cfg.maxRadius !== undefined && f.radiusMM !== undefined && f.radiusMM > cfg.maxRadius + 1e-6) {
      return { eligible: false, reason: 'above-threshold', detail: `radius ${+f.radiusMM.toFixed(4)} mm > ${cfg.maxRadius} mm` };
    }
    return { eligible: true };
  }

  if (f.kind === 'chamfer') {
    const cfg = options.removeChamfers;
    if (!cfg) return { eligible: false, reason: 'category-disabled' };
    if (typeof cfg === 'object' && cfg.maxWidth !== undefined && f.widthMM !== undefined && f.widthMM > cfg.maxWidth + 1e-6) {
      return { eligible: false, reason: 'above-threshold', detail: `width ${+f.widthMM.toFixed(4)} mm > ${cfg.maxWidth} mm` };
    }
    return { eligible: true };
  }

  if (f.kind === 'pocket') {
    const cfg = options.removePockets;
    if (!cfg) return { eligible: false, reason: 'category-disabled' };
    if (typeof cfg === 'object' && cfg.maxDepth !== undefined && f.depthMM !== undefined && f.depthMM > cfg.maxDepth + 1e-6) {
      return { eligible: false, reason: 'above-threshold', detail: `depth ${+f.depthMM.toFixed(4)} mm > ${cfg.maxDepth} mm` };
    }
    return { eligible: true };
  }

  if (f.kind === 'boss') {
    const cfg = options.removeBosses;
    if (!cfg) return { eligible: false, reason: 'category-disabled' };
    if (typeof cfg === 'object') {
      const d = f.diameterMM ?? (f.radiusMM !== undefined ? 2 * f.radiusMM : undefined);
      if (cfg.maxDiameter !== undefined && d !== undefined && d > cfg.maxDiameter + 1e-6) {
        return { eligible: false, reason: 'above-threshold', detail: `diameter ${+d.toFixed(4)} mm > ${cfg.maxDiameter} mm` };
      }
    }
    return { eligible: true };
  }

  return { eligible: false, reason: 'category-disabled' };
}

/**
 * Automatically recognize and remove small detail features (fillets, chamfers, holes, pockets, bosses)
 * from a closed solid B-rep with per-feature transactional rollback and protected-face guards.
 */
export function defeatureBrep(brep: Brep, options: DefeatureOptions = {}): DefeatureReport {
  const idPrefix = options.id ?? 'defeature';
  const dryRun = options.dryRun === true;
  const preserveValidity = options.preserveValidity !== false;
  const maxPasses = Math.max(1, options.maxPasses ?? 4);

  const keepExact = new Set(options.keepFaces ?? []);
  const keepBase = new Set((options.keepFaces ?? []).map(baseFaceName));

  const facesBefore = brep.faces.length;
  const volumeBeforeMM3 = brepMassProperties(brep, 1).volume;

  const removed: DefeaturedItem[] = [];
  const skipped: DefeatureSkippedItem[] = [];
  const failedSignatures = new Set<string>();
  const recordedSkipped = new Set<string>();

  let current = brep;
  let pass = 0;
  let stepSeq = 0;

  while (pass < maxPasses) {
    pass++;
    const rec = recognizeDirectFeatures(current);
    const ordered = [...rec.features].sort((a, b) => {
      const pDiff = featurePriority(a.kind) - featurePriority(b.kind);
      if (pDiff !== 0) return pDiff;
      return featureSizeMetric(a) - featureSizeMetric(b);
    });

    let removedThisPass = 0;

    // Group vertex-adjacent eligible fillet/chamfer chains into connected components so multi-edge
    // fillet/chamfer loops heal atomically instead of failing one face at a time (#4331).
    type DefeatureUnit = {
      readonly kind: RecognizedDirectFeature['kind'];
      readonly sig: string;
      readonly faceNames: string[];
      readonly items: RecognizedDirectFeature[];
      readonly primary: RecognizedDirectFeature;
    };
    const eligibleFeats: RecognizedDirectFeature[] = [];
    for (const feat of ordered) {
      const sig = `${feat.kind}:${[...feat.faceNames].sort().join(',')}`;
      if (failedSignatures.has(sig)) continue;
      const verdict = classifyCandidate(feat, options, keepExact, keepBase);
      if (!verdict.eligible) {
        if (!recordedSkipped.has(sig)) {
          recordedSkipped.add(sig);
          skipped.push({
            kind: feat.kind,
            faceNames: [...feat.faceNames],
            reason: verdict.reason,
            ...(verdict.detail ? { detail: verdict.detail } : {}),
          });
        }
        continue;
      }
      eligibleFeats.push(feat);
    }

    const { loops: loopById, coedges: coedgeById, edges: edgeById } = brepEdgeMaps(current);
    const faceVerts = new Map<string, Set<string>>();
    const faceIdByName = new Map<string, string>();
    for (const f of current.faces) {
      faceIdByName.set(f.name ?? f.id, f.id);
      const vSet = new Set<string>();
      for (const lid of f.loops) {
        const lp = loopById.get(lid);
        if (!lp) continue;
        for (const cid of lp.coedges) {
          const co = coedgeById.get(cid);
          const edge = co ? edgeById.get(co.edge) : undefined;
          if (edge) { vSet.add(edge.vertices[0]); vSet.add(edge.vertices[1]); }
        }
      }
      faceVerts.set(f.id, vSet);
    }
    const featVertSets = eligibleFeats.map(feat => {
      const verts = new Set<string>();
      for (const fn of feat.faceNames) {
        const fid = faceIdByName.get(fn) ?? fn;
        for (const v of faceVerts.get(fid) ?? []) verts.add(v);
      }
      return verts;
    });
    const ufParent = eligibleFeats.map((_, idx) => idx);
    const ufFind = (x: number): number => {
      while (ufParent[x] !== x) { ufParent[x] = ufParent[ufParent[x]]; x = ufParent[x]; }
      return x;
    };
    for (let i = 0; i < eligibleFeats.length; i++) {
      if (eligibleFeats[i].kind !== 'fillet' && eligibleFeats[i].kind !== 'chamfer') continue;
      for (let j = i + 1; j < eligibleFeats.length; j++) {
        if (eligibleFeats[j].kind !== eligibleFeats[i].kind) continue;
        let shares = false;
        for (const v of featVertSets[i]) {
          if (featVertSets[j].has(v)) { shares = true; break; }
        }
        if (shares) {
          const ri = ufFind(i), rj = ufFind(j);
          if (ri !== rj) ufParent[rj] = ri;
        }
      }
    }
    const groupedMap = new Map<number, RecognizedDirectFeature[]>();
    for (let i = 0; i < eligibleFeats.length; i++) {
      const r = ufFind(i);
      appendToMapArray(groupedMap, r, eligibleFeats[i]);
    }
    const faceAdj = new Map<string, Set<string>>();
    for (const f of current.faces) {
      const nbSet = new Set<string>();
      for (const lid of f.loops) {
        const lp = loopById.get(lid);
        if (!lp) continue;
        for (const cid of lp.coedges) {
          const co = coedgeById.get(cid);
          const tw = co?.twin ? coedgeById.get(co.twin) : undefined;
          const nbFace = tw ? loopById.get(tw.loop)?.face : undefined;
          if (nbFace && nbFace !== f.id) nbSet.add(nbFace);
        }
      }
      faceAdj.set(f.id, nbSet);
    }
    const units: DefeatureUnit[] = [];
    for (const grp of groupedMap.values()) {
      const faceNameSet = new Set(grp.flatMap(f => f.faceNames));
      if (grp[0].kind === 'fillet') {
        // Absorb adjacent spherical/toroidal/NURBS corner blend patches bridging >= 2 fillet faces
        // in this chain so 3-edge corner fillets heal atomically (#5450).
        const unitFaceIds = new Set<string>();
        for (const fn of faceNameSet) {
          const fid = faceIdByName.get(fn) ?? fn;
          unitFaceIds.add(fid);
        }
        let absorbed = true;
        while (absorbed) {
          absorbed = false;
          for (const f of current.faces) {
            if (unitFaceIds.has(f.id)) continue;
            const fname = f.name ?? f.id;
            if (keepExact.has(fname) || keepBase.has(baseFaceName(fname))) continue;
            if (f.analytic?.kind === 'plane') continue;
            const nbs = faceAdj.get(f.id);
            if (!nbs || nbs.size === 0) continue;
            let unitNbCount = 0;
            for (const nbId of nbs) {
              if (unitFaceIds.has(nbId)) unitNbCount++;
            }
            if (unitNbCount >= 2) {
              unitFaceIds.add(f.id);
              faceNameSet.add(fname);
              absorbed = true;
            }
          }
        }
      }
      const faceNames = [...faceNameSet];
      const sig = `${grp[0].kind}:${[...faceNames].sort().join(',')}`;
      if (failedSignatures.has(sig)) continue;
      units.push({ kind: grp[0].kind, sig, faceNames, items: grp, primary: grp[0] });
    }

    const passFailures: DefeatureSkippedItem[] = [];
    for (const unit of units) {
      const feat = unit.primary;
      const sig = unit.sig;
      if (dryRun) {
        for (const item of unit.items) {
          removed.push({
            pass,
            kind: item.kind,
            faceNames: [...item.faceNames],
            ...(item.radiusMM !== undefined ? { radiusMM: item.radiusMM } : {}),
            ...(item.diameterMM !== undefined ? { diameterMM: item.diameterMM } : {}),
            ...(item.widthMM !== undefined ? { widthMM: item.widthMM } : {}),
            ...(item.depthMM !== undefined ? { depthMM: item.depthMM } : {}),
            volumeDeltaMM3: 0,
          });
        }
        continue;
      }

      // Verify all target faces still exist on `current` (a prior removal in this pass may have merged/renamed faces)
      const liveNames = new Set(current.faces.map(f => f.name ?? f.id));
      if (!unit.faceNames.every(fn => liveNames.has(fn))) {
        // Re-recognize in next pass rather than forcing stale face names
        continue;
      }

      const volPrev = brepMassProperties(current, 1).volume;
      try {
        const res = deleteFacesAndHeal(current, unit.faceNames, {
          id: `${idPrefix}_s${stepSeq++}`,
          expandCoaxial: true,
        });
        if (preserveValidity) {
          const chk = checkBrep(res.brep);
          if (!chk.valid) {
            failedSignatures.add(sig);
            passFailures.push({
              kind: unit.kind,
              faceNames: [...unit.faceNames],
              reason: 'invalid-brep',
              detail: chk.issues[0] ?? 'healed B-rep failed checkBrep',
            });
            continue;
          }
        }
        const volNext = brepMassProperties(res.brep, 1).volume;
        current = res.brep;
        removedThisPass++;
        removed.push({
          pass,
          kind: unit.kind,
          faceNames: [...unit.faceNames],
          ...(feat.radiusMM !== undefined ? { radiusMM: feat.radiusMM } : {}),
          ...(feat.diameterMM !== undefined ? { diameterMM: feat.diameterMM } : {}),
          ...(feat.widthMM !== undefined ? { widthMM: feat.widthMM } : {}),
          ...(feat.depthMM !== undefined ? { depthMM: feat.depthMM } : {}),
          volumeDeltaMM3: volNext - volPrev,
        });
      } catch (cause) {
        failedSignatures.add(sig);
        passFailures.push({
          kind: unit.kind,
          faceNames: [...unit.faceNames],
          reason: 'heal-failed',
          detail: cause instanceof Error ? cause.message : String(cause),
        });
      }
    }

    if (dryRun || removedThisPass === 0) {
      skipped.push(...passFailures);
      break;
    }
    // Topology changed in this pass: clear transient failure memory so features unblocked by
    // removed neighbors (e.g. a hole whose rim chamfer was just removed) retry in the next pass (#5450).
    failedSignatures.clear();
  }

  const facesAfter = current.faces.length;
  const volumeAfterMM3 = brepMassProperties(current, 1).volume;
  const faceReductionPct = facesBefore > 0 ? ((facesBefore - facesAfter) / facesBefore) * 100 : 0;
  const volumeChangePct = volumeBeforeMM3 > 0 ? (Math.abs(volumeAfterMM3 - volumeBeforeMM3) / volumeBeforeMM3) * 100 : 0;

  return {
    brep: current,
    dryRun,
    passes: pass,
    removed,
    skipped,
    facesBefore,
    facesAfter,
    faceReductionPct,
    volumeBeforeMM3,
    volumeAfterMM3,
    volumeChangePct,
    valid: checkBrep(current).valid,
  };
}

/** Dry-run preview of `defeatureBrep` (returns candidate feature removals without modifying geometry). */
export function previewDefeature(brep: Brep, options: Omit<DefeatureOptions, 'dryRun'> = {}): DefeatureReport {
  return defeatureBrep(brep, { ...options, dryRun: true });
}
