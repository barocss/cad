// #1541: WebGPU/DFM spatial 3D pins, one-click auto-fix proposals, and before/after preview diff.
import type { BodyRef, ModelNode, StudioDoc } from '../doc/types';
import type { BodyResult, EvalResult } from '../engine/evaluate';
import type { Vec3 } from '../engine/mesh';
import { printability, type PrintabilityReport, type PrintRule } from './rules';
import { r3Signed as r3 } from '../util/round';

export type DfmPinCategory =
  | 'thin-wall'
  | 'sharp-corner'
  | 'undercut'
  | 'low-draft'
  | 'small-hole'
  | 'overhang'
  | 'gap'
  | 'general';

export type DfmFixKind =
  | 'increase-shell-thickness'
  | 'decrease-shell-thickness'
  | 'widen-hole-diameter'
  | 'increase-fillet-radius'
  | 'add-corner-fillet'
  | 'add-draft-angle'
  | 'side-action-core';

export interface DfmFixProposal {
  readonly id: string;
  readonly kind: DfmFixKind;
  readonly label: string;
  readonly summary: string;
  readonly advisoryOnly?: true;
  readonly nodeIndex?: number;
  readonly parent?: BodyRef;
  readonly edges?: readonly string[];
  readonly faces?: readonly string[];
  readonly pull?: Vec3;
  readonly targetValueMM?: number;
  readonly targetAngleDeg?: number;
  readonly direction?: Vec3;
}

export interface DfmSpatialPin {
  readonly id: string;
  readonly ruleId: string;
  readonly category: DfmPinCategory;
  readonly severity: 'fail' | 'warn';
  readonly position: Vec3;
  readonly bodyKey?: string;
  readonly entities: readonly string[];
  readonly title: string;
  readonly detail: string;
  readonly measured?: number;
  readonly limit?: number;
  readonly unit?: string;
  readonly fixes: readonly DfmFixProposal[];
}

export interface DfmFixApplyResult {
  readonly ok: boolean;
  readonly doc: StudioDoc;
  readonly reason?: string;
}

export interface DfmFixPreviewDiff {
  readonly ok: boolean;
  readonly reason?: string;
  readonly nextDoc?: StudioDoc;
  readonly beforeVolumeMM3: number;
  readonly afterVolumeMM3: number | null;
  readonly volumeDeltaMM3: number | null;
  readonly beforeFailCount: number;
  readonly afterFailCount: number | null;
  readonly beforeWarnCount: number;
  readonly afterWarnCount: number | null;
  readonly resolvedRuleIds: readonly string[];
  readonly newlyAffectedEntities?: readonly string[];
}


const ANCESTOR_REF_KEYS = ['parent', 'target', 'tool', 'base', 'left', 'right'] as const;
const EMPTY_STRINGS: readonly string[] = [];
const EMPTY_DFM_FIXES: readonly DfmFixProposal[] = [];

function categoryOf(ruleId: string): DfmPinCategory {
  if (ruleId === 'wall' || ruleId === 'wall-rec' || ruleId === 'wall-material' || ruleId === 'wall-uniform') return 'thin-wall';
  if (ruleId === 'inside-radius') return 'sharp-corner';
  if (ruleId === 'undercut') return 'undercut';
  if (ruleId === 'draft') return 'low-draft';
  if (ruleId === 'hole' || ruleId === 'horizontal-hole') return 'small-hole';
  if (ruleId === 'overhang') return 'overhang';
  if (ruleId === 'gap') return 'gap';
  return 'general';
}

function titleOf(category: DfmPinCategory, ruleId: string): string {
  switch (category) {
    case 'thin-wall': return 'Thin wall';
    case 'sharp-corner': return 'Sharp inside corner';
    case 'undercut': return 'Mold undercut';
    case 'low-draft': return 'Insufficient draft angle';
    case 'small-hole': return ruleId === 'horizontal-hole' ? 'Horizontal hole sag' : 'Hole below minimum diameter';
    case 'overhang': return 'Unsupported overhang';
    case 'gap': return 'Insufficient body clearance';
    default: return ruleId;
  }
}

function bodyBoundsCenter(body: BodyResult): Vec3 {
  const { min, max } = body.mesh.bounds;
  return [
    r3(0.5 * (min[0] + max[0])),
    r3(0.5 * (min[1] + max[1])),
    r3(0.5 * (min[2] + max[2])),
  ];
}

function resolveEntitiesPosition(
  bodies: readonly BodyResult[],
  entities: readonly string[] | undefined,
): { position: Vec3; bodyKey?: string } | null {
  if (!bodies.length) return null;
  const names = entities ?? EMPTY_STRINGS;
  if (names.length > 0) {
    const wanted = new Set(names);
    let sx = 0, sy = 0, sz = 0, count = 0;
    let bodyKey: string | undefined;
    for (const body of bodies) {
      if (wanted.has(body.key)) {
        return { position: bodyBoundsCenter(body), bodyKey: body.key };
      }
      for (const face of body.mesh.faces) {
        if (wanted.has(face.name) || wanted.has(face.id) || wanted.has(face.name.split('+')[0])) {
          sx += face.centroid[0];
          sy += face.centroid[1];
          sz += face.centroid[2];
          count++;
          bodyKey ??= body.key;
        }
      }
      if (count === 0) {
        for (const edge of body.mesh.edges) {
          if (edge.names.some(n => wanted.has(n))) {
            sx += 0.5 * (edge.a[0] + edge.b[0]);
            sy += 0.5 * (edge.a[1] + edge.b[1]);
            sz += 0.5 * (edge.a[2] + edge.b[2]);
            count++;
            bodyKey ??= body.key;
          }
        }
      }
    }
    if (count > 0) {
      return { position: [r3(sx / count), r3(sy / count), r3(sz / count)], bodyKey };
    }
    return { position: bodyBoundsCenter(bodies[0]), bodyKey: undefined };
  }
  return { position: bodyBoundsCenter(bodies[0]), bodyKey: bodies.length === 1 ? bodies[0].key : undefined };
}

function bodyAncestorNodes(doc: StudioDoc, bodies: readonly BodyResult[], bodyKey?: string): Set<number> | null {
  if (!bodyKey) return null;
  const body = bodies.find(b => b.key === bodyKey);
  const rootIdx = body?.ref?.node;
  if (typeof rootIdx !== 'number' || !Number.isInteger(rootIdx) || rootIdx < 0 || rootIdx >= doc.nodes.length) {
    return null;
  }
  const visited = new Set<number>();
  const stack: number[] = [rootIdx];
  while (stack.length > 0) {
    const idx = stack.pop()!;
    if (visited.has(idx) || idx < 0 || idx >= doc.nodes.length) continue;
    visited.add(idx);
    const node = doc.nodes[idx] as Record<string, unknown>;
    for (const key of ANCESTOR_REF_KEYS) {
      const ref = node[key] as { node?: number } | undefined;
      if (ref && typeof ref.node === 'number') stack.push(ref.node);
    }
    if (Array.isArray(node.parents)) {
      for (const ref of node.parents as Array<{ node?: number }>) {
        if (ref && typeof ref.node === 'number') stack.push(ref.node);
      }
    }
  }
  return visited;
}

function proposalsForRule(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  report: PrintabilityReport,
  rule: PrintRule,
  category: DfmPinCategory,
  bodyKey?: string,
): DfmFixProposal[] {
  const out: DfmFixProposal[] = [];
  const limit = rule.limit;
  const allowedNodes = bodyAncestorNodes(doc, bodies, bodyKey);

  if (category === 'thin-wall' && typeof limit === 'number' && limit > 0) {
    const isOverMax = rule.id === 'wall-material' && typeof rule.value === 'number' && rule.value > limit + 1e-6;
    if (isOverMax) {
      // Two-sided material wall rule exceeded on the thick side: propose thinning within the upper bound.
      const target = r3(Math.max(0.4, Math.floor(limit * 10) / 10));
      doc.nodes.forEach((node, idx) => {
        if (node.suppressed) return;
        if (allowedNodes && !allowedNodes.has(idx)) return;
        if (node.kind === 'shell' && typeof node.thickness === 'number' && node.thickness > limit + 1e-6) {
          out.push({
            id: `fix:${rule.id}:shell-thin:${idx}`,
            kind: 'decrease-shell-thickness',
            label: `Reduce shell thickness to ${target} mm`,
            summary: `Update feature #${idx} shell thickness from ${r3(node.thickness)} mm to ${target} mm`,
            nodeIndex: idx,
            targetValueMM: target,
          });
        }
      });
    } else {
      const target = r3(Math.ceil(limit * 10) / 10);
      doc.nodes.forEach((node, idx) => {
        if (node.suppressed) return;
        if (allowedNodes && !allowedNodes.has(idx)) return;
        if (node.kind === 'shell' && typeof node.thickness === 'number' && node.thickness < limit - 1e-6) {
          out.push({
            id: `fix:${rule.id}:shell:${idx}`,
            kind: 'increase-shell-thickness',
            label: `Increase shell thickness to ${target} mm`,
            summary: `Update feature #${idx} shell thickness from ${r3(node.thickness)} mm to ${target} mm`,
            nodeIndex: idx,
            targetValueMM: target,
          });
        }
      });
    }
  }

  if (category === 'small-hole' && rule.id === 'hole' && typeof limit === 'number' && limit > 0) {
    const targetDia = r3(Math.ceil(limit * 10) / 10);
    doc.nodes.forEach((node, idx) => {
      if (node.suppressed) return;
      if (allowedNodes && !allowedNodes.has(idx)) return;
      if (node.kind === 'hole' && typeof node.radius === 'number' && node.radius * 2 < limit - 1e-6) {
        out.push({
          id: `fix:${rule.id}:hole:${idx}`,
          kind: 'widen-hole-diameter',
          label: `Widen hole to Ø${targetDia} mm`,
          summary: `Update feature #${idx} hole diameter from Ø${r3(node.radius * 2)} mm to Ø${targetDia} mm`,
          nodeIndex: idx,
          targetValueMM: targetDia,
        });
      }
    });
  }

  if (category === 'sharp-corner' && typeof limit === 'number' && limit > 0) {
    const targetR = r3(Math.max(0.5, Math.ceil(limit * 10) / 10));
    doc.nodes.forEach((node, idx) => {
      if (node.suppressed) return;
      if (allowedNodes && !allowedNodes.has(idx)) return;
      if (node.kind === 'fillet' && typeof node.radius === 'number' && node.radius < limit - 1e-6) {
        out.push({
          id: `fix:${rule.id}:fillet:${idx}`,
          kind: 'increase-fillet-radius',
          label: `Increase fillet radius to R${targetR} mm`,
          summary: `Update feature #${idx} fillet radius from R${r3(node.radius)} mm to R${targetR} mm`,
          nodeIndex: idx,
          targetValueMM: targetR,
        });
      }
    });
    if (out.length === 0) {
      const body = bodies.find(b => b.key === bodyKey) ?? bodies[0];
      const faceNames = new Set(rule.entities ?? []);
      if (body?.ref && faceNames.size > 0) {
        const edgeNames: string[] = [];
        for (const edge of body.mesh.edges) {
          const fa = body.mesh.faces[edge.faces[0]]?.name;
          const fb = body.mesh.faces[edge.faces[1]]?.name;
          if ((fa && faceNames.has(fa)) && (fb && faceNames.has(fb)) && edge.names[0]) {
            edgeNames.push(edge.names[0]);
          }
        }
        if (edgeNames.length > 0) {
          out.push({
            id: `fix:${rule.id}:add-fillet`,
            kind: 'add-corner-fillet',
            label: `Add R${targetR} mm corner fillet (${edgeNames.length} edge${edgeNames.length === 1 ? '' : 's'})`,
            summary: `Add a R${targetR} mm fillet on sharp interior corner edges`,
            parent: body.ref,
            edges: edgeNames.slice(0, 8),
            targetValueMM: targetR,
          });
        }
      }
    }
  }

  if (category === 'low-draft' && typeof limit === 'number' && limit > 0 && report.direction) {
    const steepFaces = (report.mould?.draft ?? []).filter(f => f.cls === 'steep').map(f => f.face);
    const body = bodies.find(b => b.key === bodyKey) ?? bodies[0];
    if (body?.ref && steepFaces.length > 0) {
      const targetDeg = r3(Math.ceil(limit * 10) / 10);
      out.push({
        id: `fix:${rule.id}:add-draft`,
        kind: 'add-draft-angle',
        label: `Add ${targetDeg}° draft to ${steepFaces.length} steep face${steepFaces.length === 1 ? '' : 's'}`,
        summary: `Apply ${targetDeg}° draft along pull [${report.direction.map(r3).join(', ')}]`,
        parent: body.ref,
        faces: steepFaces.slice(0, 12),
        pull: report.direction,
        targetAngleDeg: targetDeg,
      });
    }
  }

  return out;
}

/**
 * Extracts 3D spatial DFM pins and deterministic one-click fix proposals from a `PrintabilityReport`
 * and its evaluated body meshes.
 */
export function extractDfmSpatialPins(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  report: PrintabilityReport,
): DfmSpatialPin[] {
  const pins: DfmSpatialPin[] = [];

  for (const rule of report.rules) {
    if (rule.status !== 'fail' && rule.status !== 'warn') continue;
    const category = categoryOf(rule.id);

    // Emit one spatial pin per undercut region using its exact centroid when available.
    if (category === 'undercut' && report.mould?.undercuts?.length) {
      report.mould.undercuts.forEach((region, idx) => {
        const fixes: readonly DfmFixProposal[] = region.side_action
          ? [{
              id: `fix:undercut:side-action:${idx}`,
              kind: 'side-action-core',
              label: `Add side-action core [${region.side_action.map(r3).join(', ')}]`,
              summary: `Region (${r3(region.area)} mm²) clears along side-action vector [${region.side_action.map(r3).join(', ')}]`,
              advisoryOnly: true,
              direction: region.side_action,
            }]
          : EMPTY_DFM_FIXES;
        pins.push({
          id: `pin:undercut:${idx}`,
          ruleId: rule.id,
          category: 'undercut',
          severity: region.side_action ? 'warn' : 'fail',
          position: [r3(region.centroid[0]), r3(region.centroid[1]), r3(region.centroid[2])],
          bodyKey: region.body,
          entities: [...region.faces],
          title: region.side_action ? 'Undercut (side action available)' : 'Trapped undercut',
          detail: `${r3(region.area)} mm² on ${region.faces.join(', ')}`,
          measured: region.area,
          unit: 'mm²',
          fixes,
        });
      });
      continue;
    }

    const loc = resolveEntitiesPosition(bodies, rule.entities);
    if (!loc) continue;
    const fixes = proposalsForRule(doc, bodies, report, rule, category, loc.bodyKey);
    pins.push({
      id: `pin:${rule.id}`,
      ruleId: rule.id,
      category,
      severity: rule.status,
      position: loc.position,
      bodyKey: loc.bodyKey,
      entities: [...(rule.entities ?? [])],
      title: titleOf(category, rule.id),
      detail: rule.message,
      ...(rule.value !== undefined ? { measured: rule.value } : {}),
      ...(rule.limit !== undefined ? { limit: rule.limit } : {}),
      ...(rule.unit !== undefined ? { unit: rule.unit } : {}),
      fixes,
    });
  }

  return pins;
}

/**
 * Applies a single deterministic `DfmFixProposal` to `doc`, returning a new `StudioDoc` without mutating the input.
 */
export function applyDfmFixProposal(doc: StudioDoc, proposal: DfmFixProposal): DfmFixApplyResult {
  if (proposal.advisoryOnly) {
    return { ok: false, doc, reason: 'This proposal is advisory tooling guidance and cannot be auto-applied to the part feature tree' };
  }

  if (proposal.kind === 'increase-shell-thickness') {
    const idx = proposal.nodeIndex;
    const target = proposal.targetValueMM;
    if (idx === undefined || target === undefined || !(target > 0)) return { ok: false, doc, reason: 'Invalid shell thickness target' };
    const node = doc.nodes[idx];
    if (!node || node.kind !== 'shell' || node.suppressed) return { ok: false, doc, reason: `Feature #${idx} is not an active shell node` };
    if (typeof node.thickness === 'number' && node.thickness >= target - 1e-6) {
      return { ok: false, doc, reason: `Stale proposal: feature #${idx} shell thickness (${r3(node.thickness)} mm) already meets ${target} mm` };
    }
    const nodes = doc.nodes.map((n, i) => (i === idx ? { ...node, thickness: target } : n));
    return { ok: true, doc: { ...doc, nodes } };
  }

  if (proposal.kind === 'decrease-shell-thickness') {
    const idx = proposal.nodeIndex;
    const target = proposal.targetValueMM;
    if (idx === undefined || target === undefined || !(target > 0)) return { ok: false, doc, reason: 'Invalid shell thickness target' };
    const node = doc.nodes[idx];
    if (!node || node.kind !== 'shell' || node.suppressed) return { ok: false, doc, reason: `Feature #${idx} is not an active shell node` };
    if (typeof node.thickness === 'number' && node.thickness <= target + 1e-6) {
      return { ok: false, doc, reason: `Stale proposal: feature #${idx} shell thickness (${r3(node.thickness)} mm) is already within ${target} mm` };
    }
    const nodes = doc.nodes.map((n, i) => (i === idx ? { ...node, thickness: target } : n));
    return { ok: true, doc: { ...doc, nodes } };
  }

  if (proposal.kind === 'widen-hole-diameter') {
    const idx = proposal.nodeIndex;
    const targetDia = proposal.targetValueMM;
    if (idx === undefined || targetDia === undefined || !(targetDia > 0)) return { ok: false, doc, reason: 'Invalid hole diameter target' };
    const node = doc.nodes[idx];
    if (!node || node.kind !== 'hole' || node.suppressed) return { ok: false, doc, reason: `Feature #${idx} is not an active hole node` };
    if (typeof node.radius === 'number' && node.radius * 2 >= targetDia - 1e-6) {
      return { ok: false, doc, reason: `Stale proposal: feature #${idx} hole diameter (Ø${r3(node.radius * 2)} mm) already meets Ø${targetDia} mm` };
    }
    const nodes = doc.nodes.map((n, i) => (i === idx ? { ...node, radius: targetDia / 2 } : n));
    return { ok: true, doc: { ...doc, nodes } };
  }

  if (proposal.kind === 'increase-fillet-radius') {
    const idx = proposal.nodeIndex;
    const targetR = proposal.targetValueMM;
    if (idx === undefined || targetR === undefined || !(targetR > 0)) return { ok: false, doc, reason: 'Invalid fillet radius target' };
    const node = doc.nodes[idx];
    if (!node || node.kind !== 'fillet' || node.suppressed) return { ok: false, doc, reason: `Feature #${idx} is not an active fillet node` };
    if (typeof node.radius === 'number' && node.radius >= targetR - 1e-6) {
      return { ok: false, doc, reason: `Stale proposal: feature #${idx} fillet radius (R${r3(node.radius)} mm) already meets R${targetR} mm` };
    }
    const nodes = doc.nodes.map((n, i) => (i === idx ? { ...node, radius: targetR } : n));
    return { ok: true, doc: { ...doc, nodes } };
  }

  if (proposal.kind === 'add-corner-fillet') {
    if (!proposal.parent || !proposal.edges?.length || !(proposal.targetValueMM && proposal.targetValueMM > 0)) {
      return { ok: false, doc, reason: 'Missing parent body, edges, or fillet radius' };
    }
    const newNode: ModelNode = {
      kind: 'fillet',
      parent: proposal.parent,
      edges: [...proposal.edges],
      radius: proposal.targetValueMM,
    };
    const nextIdx = doc.nodes.length;
    const outputs = { ...doc.outputs };
    for (const [key, ref] of Object.entries(outputs)) {
      if (ref.node === proposal.parent.node && ref.side === proposal.parent.side) {
        outputs[key] = { node: nextIdx, side: 'solid' };
      }
    }
    return { ok: true, doc: { ...doc, nodes: [...doc.nodes, newNode], outputs } };
  }

  if (proposal.kind === 'add-draft-angle') {
    if (!proposal.parent || !proposal.faces?.length || !proposal.pull || !(proposal.targetAngleDeg && proposal.targetAngleDeg > 0)) {
      return { ok: false, doc, reason: 'Missing parent body, faces, pull direction, or draft angle' };
    }
    const newNode: ModelNode = {
      kind: 'draft',
      parent: proposal.parent,
      faces: [...proposal.faces],
      pull: proposal.pull,
      angle: proposal.targetAngleDeg,
    };
    const nextIdx = doc.nodes.length;
    const outputs = { ...doc.outputs };
    for (const [key, ref] of Object.entries(outputs)) {
      if (ref.node === proposal.parent.node && ref.side === proposal.parent.side) {
        outputs[key] = { node: nextIdx, side: 'solid' };
      }
    }
    return { ok: true, doc: { ...doc, nodes: [...doc.nodes, newNode], outputs } };
  }

  return { ok: false, doc, reason: `Unsupported DFM fix kind: ${proposal.kind}` };
}

function sumVolume(bodies: readonly BodyResult[]): number {
  return bodies.reduce((acc, b) => acc + (b.volume ?? 0), 0);
}

/**
 * Evaluates a `DfmFixProposal` against the current part and returns a before-vs-after DFM & volume preview diff.
 */
export async function previewDfmFixDiff(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  beforeReport: PrintabilityReport,
  proposal: DfmFixProposal,
  evaluate: (doc: StudioDoc) => Promise<EvalResult | null>,
): Promise<DfmFixPreviewDiff> {
  const beforeVolumeMM3 = r3(sumVolume(bodies));
  const beforeFailCount = beforeReport.rules.filter(r => r.status === 'fail').length;
  const beforeWarnCount = beforeReport.rules.filter(r => r.status === 'warn').length;

  const applied = applyDfmFixProposal(doc, proposal);
  if (!applied.ok) {
    return {
      ok: false,
      reason: applied.reason,
      beforeVolumeMM3,
      afterVolumeMM3: null,
      volumeDeltaMM3: null,
      beforeFailCount,
      afterFailCount: null,
      beforeWarnCount,
      afterWarnCount: null,
      resolvedRuleIds: EMPTY_STRINGS,
    };
  }

  const evalRes = await evaluate(applied.doc);
  if (!evalRes || !evalRes.ok) {
    return {
      ok: false,
      reason: evalRes && !evalRes.ok ? (evalRes.error.title || evalRes.error.hint) : 'Evaluation failed',
      beforeVolumeMM3,
      afterVolumeMM3: null,
      volumeDeltaMM3: null,
      beforeFailCount,
      afterFailCount: null,
      beforeWarnCount,
      afterWarnCount: null,
      resolvedRuleIds: EMPTY_STRINGS,
    };
  }

  const afterReport = await printability(applied.doc, evalRes.bodies, evaluate, {
    ...(beforeReport.direction ? { direction: beforeReport.direction } : {}),
  });
  const afterVolumeMM3 = r3(sumVolume(evalRes.bodies));
  const afterFailCount = afterReport.rules.filter(r => r.status === 'fail').length;
  const afterWarnCount = afterReport.rules.filter(r => r.status === 'warn').length;

  const afterById = new Map(afterReport.rules.map(r => [r.id, r.status]));
  const resolvedRuleIds: string[] = [];
  for (const r of beforeReport.rules) {
    if (r.status !== 'fail' && r.status !== 'warn') continue;
    const afterStatus = afterById.get(r.id);
    if (afterStatus === 'pass' || (r.status === 'fail' && afterStatus === 'warn')) {
      resolvedRuleIds.push(r.id);
    }
  }

  const beforeBadEntities = new Set<string>();
  for (const r of beforeReport.rules) {
    if (r.status === 'fail' || r.status === 'warn') {
      for (const ent of r.entities ?? []) beforeBadEntities.add(ent);
    }
  }
  const newlyAffectedEntities: string[] = [];
  for (const r of afterReport.rules) {
    if (r.status === 'fail' || r.status === 'warn') {
      for (const ent of r.entities ?? []) {
        if (!beforeBadEntities.has(ent) && !newlyAffectedEntities.includes(ent)) {
          newlyAffectedEntities.push(ent);
        }
      }
    }
  }

  return {
    ok: true,
    nextDoc: applied.doc,
    beforeVolumeMM3,
    afterVolumeMM3,
    volumeDeltaMM3: r3(afterVolumeMM3 - beforeVolumeMM3),
    beforeFailCount,
    afterFailCount,
    beforeWarnCount,
    afterWarnCount,
    resolvedRuleIds,
    newlyAffectedEntities,
  };
}
