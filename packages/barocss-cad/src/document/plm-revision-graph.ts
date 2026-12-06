// #1588: CAD-Native PLM — Multi-Level BOM, Revision DAG, Where-Used ECO Impact & Approval Workflow

export type PlmLifecycleState = 'WIP' | 'IN_REVIEW' | 'RELEASED' | 'OBSOLETE';

export interface PlmBomChildRef {
  readonly partId: string;
  readonly revision: string;
  readonly qty: number;
}

export interface PlmPartRevision {
  readonly partId: string;
  readonly revision: string;
  readonly parentRevision?: string;
  readonly name: string;
  readonly unitMassG: number;
  readonly state: PlmLifecycleState;
  readonly children: readonly PlmBomChildRef[];
  readonly approvers: readonly string[];
  readonly requiredApprovals: number;
}

export interface IndentedBomLine {
  readonly level: number;
  readonly partId: string;
  readonly revision: string;
  readonly name: string;
  readonly qty: number;
  readonly extendedQty: number;
  readonly extendedMassG: number;
}

export interface WhereUsedImpactReport {
  readonly targetPartId: string;
  readonly directParents: readonly string[];
  readonly affectedTopAssemblies: readonly string[];
  readonly allImpactedParts: readonly string[];
}

function revKey(partId: string, revision: string): string {
  return `${partId}@${revision}`;
}

/**
 * CAD-native PLM vault tracking part revisions, multi-level BOM hierarchies,
 * Where-Used ECO blast radius, and lifecycle approval gates.
 */
export class PlmVault {
  private readonly revisions = new Map<string, PlmPartRevision>();

  addRevision(rev: Omit<PlmPartRevision, 'state' | 'approvers'> & { readonly state?: PlmLifecycleState; readonly approvers?: readonly string[] }): PlmPartRevision {
    const entry: PlmPartRevision = {
      ...rev,
      state: rev.state ?? 'WIP',
      approvers: [...(rev.approvers ?? [])],
    };
    this.revisions.set(revKey(entry.partId, entry.revision), entry);
    return entry;
  }

  getRevision(partId: string, revision: string): PlmPartRevision | undefined {
    return this.revisions.get(revKey(partId, revision));
  }

  submitForReview(partId: string, revision: string): PlmPartRevision {
    const cur = this.revisions.get(revKey(partId, revision));
    if (!cur) throw new Error(`Unknown revision ${partId}@${revision}`);
    if (cur.state !== 'WIP') throw new Error(`Cannot submit ${partId}@${revision} from state ${cur.state}`);
    const next: PlmPartRevision = { ...cur, state: 'IN_REVIEW' };
    this.revisions.set(revKey(partId, revision), next);
    return next;
  }

  approve(partId: string, revision: string, approver: string): PlmPartRevision {
    const cur = this.revisions.get(revKey(partId, revision));
    if (!cur) throw new Error(`Unknown revision ${partId}@${revision}`);
    if (cur.state !== 'IN_REVIEW') throw new Error(`Cannot approve ${partId}@${revision} in state ${cur.state}`);
    const approvers = cur.approvers.includes(approver) ? cur.approvers : [...cur.approvers, approver];
    const nextState: PlmLifecycleState = approvers.length >= cur.requiredApprovals ? 'RELEASED' : 'IN_REVIEW';
    const next: PlmPartRevision = { ...cur, approvers, state: nextState };
    this.revisions.set(revKey(partId, revision), next);
    return next;
  }

  /**
   * Recursively rolls up an indented multi-level BOM with extended quantities and total mass.
   */
  computeIndentedBom(rootPartId: string, rootRevision: string): { readonly lines: readonly IndentedBomLine[]; readonly totalMassG: number } {
    const lines: IndentedBomLine[] = [];
    const walk = (partId: string, revision: string, level: number, parentQty: number, path: Set<string>): number => {
      const key = revKey(partId, revision);
      if (path.has(key)) throw new Error(`Cyclic BOM reference detected at ${key}`);
      const rev = this.revisions.get(key);
      if (!rev) throw new Error(`Missing BOM component ${key}`);
      path.add(key);

      let subtreeMass = rev.unitMassG * parentQty;
      const lineIdx = lines.length;
      lines.push({
        level,
        partId: rev.partId,
        revision: rev.revision,
        name: rev.name,
        qty: level === 0 ? 1 : parentQty,
        extendedQty: parentQty,
        extendedMassG: subtreeMass,
      });

      for (const child of rev.children) {
        subtreeMass += walk(child.partId, child.revision, level + 1, parentQty * child.qty, path);
      }
      lines[lineIdx] = { ...lines[lineIdx], extendedMassG: Math.round(subtreeMass * 1e3) / 1e3 };
      path.delete(key);
      return subtreeMass;
    };

    const totalMassG = Math.round(walk(rootPartId, rootRevision, 0, 1, new Set()) * 1e3) / 1e3;
    return { lines, totalMassG };
  }

  /**
   * Computes Where-Used ECO impact by traversing reverse parent references across all stored revisions.
   */
  whereUsedImpact(targetPartId: string): WhereUsedImpactReport {
    const parentMap = new Map<string, Set<string>>();
    for (const rev of this.revisions.values()) {
      for (const child of rev.children) {
        if (!parentMap.has(child.partId)) parentMap.set(child.partId, new Set());
        parentMap.get(child.partId)!.add(rev.partId);
      }
    }

    const directParents = [...(parentMap.get(targetPartId) ?? [])];
    const visited = new Set<string>();
    const queue = [...directParents];
    const topAssemblies: string[] = [];

    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      const parents = parentMap.get(cur);
      if (!parents || parents.size === 0) {
        topAssemblies.push(cur);
      } else {
        for (const p of parents) queue.push(p);
      }
    }

    return {
      targetPartId,
      directParents,
      affectedTopAssemblies: topAssemblies,
      allImpactedParts: [...visited],
    };
  }
}
