// #1540: Unified 3D + 2D Drawing + BOM revision / ECO diff engine.
import type { StudioDoc } from '../doc/types';
import type { Bom, BomLine } from './core';

export type BomDiffStatus = 'added' | 'removed' | 'changed' | 'unchanged';

export interface BomLineDiff {
  readonly key: string;
  readonly item: string;
  readonly status: BomDiffStatus;
  readonly qtyBefore: number;
  readonly qtyAfter: number;
  readonly qtyDelta: number;
  readonly massBeforeG: number | null;
  readonly massAfterG: number | null;
  readonly massDeltaG: number | null;
  readonly materialBefore: string | null;
  readonly materialAfter: string | null;
}

export interface BomDiffReport {
  readonly lines: readonly BomLineDiff[];
  readonly addedCount: number;
  readonly removedCount: number;
  readonly changedCount: number;
  readonly unchangedCount: number;
  readonly totalQtyDelta: number;
  readonly totalMassDeltaG: number;
}

export interface EcoParameterDelta {
  readonly name: string;
  readonly status: 'added' | 'removed' | 'changed';
  readonly before: number | null;
  readonly after: number | null;
  readonly delta: number | null;
}

export interface EcoFeatureDelta {
  readonly index: number;
  readonly status: 'added' | 'removed' | 'changed';
  readonly beforeKind: string | null;
  readonly afterKind: string | null;
}

export interface EcoDrawingDelta {
  readonly id: string;
  readonly status: 'added' | 'removed' | 'changed';
  readonly kind: string;
}

export interface EcoInstanceDelta {
  readonly id: string;
  readonly name: string;
  readonly status: 'added' | 'removed' | 'moved' | 'changed';
  readonly positionBefore: readonly [number, number, number] | null;
  readonly positionAfter: readonly [number, number, number] | null;
  readonly translationMM: number;
  readonly rotationBefore: readonly [number, number, number] | null;
  readonly rotationAfter: readonly [number, number, number] | null;
  readonly maxRotationDeltaDeg: number;
  readonly hiddenBefore: boolean | null;
  readonly hiddenAfter: boolean | null;
}

export interface EcoRevisionDiffReport {
  readonly bom: BomDiffReport;
  readonly parameters: readonly EcoParameterDelta[];
  readonly features: readonly EcoFeatureDelta[];
  readonly drawingDimensions: readonly EcoDrawingDelta[];
  readonly instances: readonly EcoInstanceDelta[];
  readonly hasChanges: boolean;
  readonly summary: string;
}

const r3 = (v: number) => Math.round(v * 1e3) / 1e3;

function lineKey(l: BomLine): string {
  return `${l.item}|${l.kind ?? 'part'}|${l.size ?? ''}|${l.row ?? ''}`;
}

function lineTotalMass(l: BomLine): number | null {
  return typeof l.mass === 'number' && Number.isFinite(l.mass) ? l.mass * l.qty : null;
}

/**
 * Compares two BOM revisions (`before` vs `after`) and produces per-line quantity, material,
 * and mass deltas along with summary totals.
 */
export function diffAssemblyBom(before: Bom, after: Bom): BomDiffReport {
  const beforeMap = new Map<string, BomLine>();
  const afterMap = new Map<string, BomLine>();
  for (const l of before.lines) beforeMap.set(lineKey(l), l);
  for (const l of after.lines) afterMap.set(lineKey(l), l);

  const keys = [...new Set([...beforeMap.keys(), ...afterMap.keys()])];
  const lines: BomLineDiff[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let changedCount = 0;
  let unchangedCount = 0;
  let totalQtyDelta = 0;
  let totalMassDeltaG = 0;

  for (const key of keys) {
    const b = beforeMap.get(key);
    const a = afterMap.get(key);
    const qtyBefore = b?.qty ?? 0;
    const qtyAfter = a?.qty ?? 0;
    const qtyDelta = qtyAfter - qtyBefore;
    const massBeforeG = b ? lineTotalMass(b) : null;
    const massAfterG = a ? lineTotalMass(a) : null;
    const massDeltaG = massBeforeG !== null || massAfterG !== null
      ? r3((massAfterG ?? 0) - (massBeforeG ?? 0))
      : null;
    const materialBefore = b?.material ?? null;
    const materialAfter = a?.material ?? null;

    let status: BomDiffStatus;
    if (!b && a) {
      status = 'added';
      addedCount++;
    } else if (b && !a) {
      status = 'removed';
      removedCount++;
    } else if (
      qtyDelta !== 0
      || materialBefore !== materialAfter
      || (massDeltaG !== null && Math.abs(massDeltaG) > 1e-3)
    ) {
      status = 'changed';
      changedCount++;
    } else {
      status = 'unchanged';
      unchangedCount++;
    }

    totalQtyDelta += qtyDelta;
    if (massDeltaG !== null) totalMassDeltaG += massDeltaG;

    lines.push({
      key,
      item: a?.item ?? b?.item ?? key,
      status,
      qtyBefore,
      qtyAfter,
      qtyDelta,
      massBeforeG: massBeforeG !== null ? r3(massBeforeG) : null,
      massAfterG: massAfterG !== null ? r3(massAfterG) : null,
      massDeltaG,
      materialBefore,
      materialAfter,
    });
  }

  return {
    lines,
    addedCount,
    removedCount,
    changedCount,
    unchangedCount,
    totalQtyDelta,
    totalMassDeltaG: r3(totalMassDeltaG),
  };
}

/**
 * Computes a unified 3D feature/parameter + 2D drawing dimension + BOM ECO revision diff.
 */
export function computeEcoRevisionDiff(
  beforeDoc: StudioDoc,
  afterDoc: StudioDoc,
  beforeBom: Bom,
  afterBom: Bom,
): EcoRevisionDiffReport {
  const bom = diffAssemblyBom(beforeBom, afterBom);

  const parameters: EcoParameterDelta[] = [];
  const bp = beforeDoc.parameters ?? {};
  const ap = afterDoc.parameters ?? {};
  for (const name of new Set([...Object.keys(bp), ...Object.keys(ap)])) {
    const hasB = Object.hasOwn(bp, name);
    const hasA = Object.hasOwn(ap, name);
    if (!hasB && hasA) {
      parameters.push({ name, status: 'added', before: null, after: ap[name], delta: null });
    } else if (hasB && !hasA) {
      parameters.push({ name, status: 'removed', before: bp[name], after: null, delta: null });
    } else if (hasB && hasA && Math.abs(ap[name] - bp[name]) > 1e-9) {
      parameters.push({ name, status: 'changed', before: bp[name], after: ap[name], delta: r3(ap[name] - bp[name]) });
    }
  }

  const features: EcoFeatureDelta[] = [];
  const maxNodes = Math.max(beforeDoc.nodes.length, afterDoc.nodes.length);
  for (let i = 0; i < maxNodes; i++) {
    const bn = beforeDoc.nodes[i];
    const an = afterDoc.nodes[i];
    if (!bn && an) {
      features.push({ index: i, status: 'added', beforeKind: null, afterKind: an.kind });
    } else if (bn && !an) {
      features.push({ index: i, status: 'removed', beforeKind: bn.kind, afterKind: null });
    } else if (bn && an && JSON.stringify(bn) !== JSON.stringify(an)) {
      features.push({ index: i, status: 'changed', beforeKind: bn.kind, afterKind: an.kind });
    }
  }

  const drawingDimensions: EcoDrawingDelta[] = [];
  const bdMap = new Map((beforeDoc.drawing?.dimensions ?? []).map(d => [d.id, d]));
  const adMap = new Map((afterDoc.drawing?.dimensions ?? []).map(d => [d.id, d]));
  for (const id of new Set([...bdMap.keys(), ...adMap.keys()])) {
    const bd = bdMap.get(id);
    const ad = adMap.get(id);
    if (!bd && ad) drawingDimensions.push({ id, status: 'added', kind: ad.kind });
    else if (bd && !ad) drawingDimensions.push({ id, status: 'removed', kind: bd.kind });
    else if (bd && ad && JSON.stringify(bd) !== JSON.stringify(ad)) {
      drawingDimensions.push({ id, status: 'changed', kind: ad.kind });
    }
  }

  const instances: EcoInstanceDelta[] = [];
  const biMap = new Map((beforeDoc.instances ?? []).map(inst => [inst.id, inst]));
  const aiMap = new Map((afterDoc.instances ?? []).map(inst => [inst.id, inst]));
  for (const id of new Set([...biMap.keys(), ...aiMap.keys()])) {
    const bi = biMap.get(id);
    const ai = aiMap.get(id);
    if (!bi && ai) {
      instances.push({
        id,
        name: ai.name,
        status: 'added',
        positionBefore: null,
        positionAfter: [...ai.position],
        translationMM: 0,
        rotationBefore: null,
        rotationAfter: [...ai.rotation],
        maxRotationDeltaDeg: 0,
        hiddenBefore: null,
        hiddenAfter: !!ai.hidden,
      });
    } else if (bi && !ai) {
      instances.push({
        id,
        name: bi.name,
        status: 'removed',
        positionBefore: [...bi.position],
        positionAfter: null,
        translationMM: 0,
        rotationBefore: [...bi.rotation],
        rotationAfter: null,
        maxRotationDeltaDeg: 0,
        hiddenBefore: !!bi.hidden,
        hiddenAfter: null,
      });
    } else if (bi && ai) {
      const dx = ai.position[0] - bi.position[0];
      const dy = ai.position[1] - bi.position[1];
      const dz = ai.position[2] - bi.position[2];
      const translationMM = r3(Math.hypot(dx, dy, dz));
      const maxRotationDeltaDeg = r3(Math.max(
        Math.abs(ai.rotation[0] - bi.rotation[0]),
        Math.abs(ai.rotation[1] - bi.rotation[1]),
        Math.abs(ai.rotation[2] - bi.rotation[2]),
      ));
      const hiddenChanged = !!bi.hidden !== !!ai.hidden;
      const moved = translationMM > 1e-6 || maxRotationDeltaDeg > 1e-6;
      const metaChanged = hiddenChanged || bi.name !== ai.name || JSON.stringify(bi.doc) !== JSON.stringify(ai.doc);
      if (moved || metaChanged) {
        instances.push({
          id,
          name: ai.name,
          status: moved && !metaChanged ? 'moved' : 'changed',
          positionBefore: [...bi.position],
          positionAfter: [...ai.position],
          translationMM,
          rotationBefore: [...bi.rotation],
          rotationAfter: [...ai.rotation],
          maxRotationDeltaDeg,
          hiddenBefore: !!bi.hidden,
          hiddenAfter: !!ai.hidden,
        });
      }
    }
  }

  const hasChanges = bom.addedCount > 0 || bom.removedCount > 0 || bom.changedCount > 0
    || parameters.length > 0 || features.length > 0 || drawingDimensions.length > 0
    || instances.length > 0;

  const parts: string[] = [];
  if (bom.addedCount + bom.removedCount + bom.changedCount > 0) {
    parts.push(`BOM (+${bom.addedCount}/-${bom.removedCount}/~${bom.changedCount})`);
  }
  if (parameters.length > 0) parts.push(`${parameters.length} param${parameters.length === 1 ? '' : 's'}`);
  if (features.length > 0) parts.push(`${features.length} feature${features.length === 1 ? '' : 's'}`);
  if (drawingDimensions.length > 0) parts.push(`${drawingDimensions.length} drawing dim${drawingDimensions.length === 1 ? '' : 's'}`);
  if (instances.length > 0) parts.push(`${instances.length} instance${instances.length === 1 ? '' : 's'}`);

  return {
    bom,
    parameters,
    features,
    drawingDimensions,
    instances,
    hasChanges,
    summary: hasChanges ? `ECO diff: ${parts.join(', ')}` : 'No ECO changes',
  };
}
