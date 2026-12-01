import { evaluateDocStability } from '@barocss/cad-model/app';
import { BASE } from '@barocss/cad-model/assembly/mates';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { StabilityHealthInput } from './designHealth';

const CONTACT_TOLERANCE_MM = 0.5;

export interface ParticipatingBounds {
  owner: string;
  min: readonly [number, number, number];
  max: readonly [number, number, number];
}

function isQualifiedSolidBody(body: BodyResult): boolean {
  return body.volume !== null && body.volume > 0 && Number.isFinite(body.volume) && !!body.centroid;
}

function boundsTouch(a: ParticipatingBounds, b: ParticipatingBounds, tol = CONTACT_TOLERANCE_MM): boolean {
  for (let k = 0; k < 3; k++) {
    if (a.max[k] + tol < b.min[k] || b.max[k] + tol < a.min[k]) return false;
  }
  return true;
}

/**
 * Whether all participating solid bodies form one connected structure (via spatial AABB
 * contact within tolerance or assembly mates). Disconnected multi-body documents
 * (e.g. independent parts laid out side-by-side at different elevations) are not a single
 * rigid structure and must not be tested as one combined tipping assembly.
 */
export function areStabilityBodiesConnected(
  doc: Pick<StudioDoc, 'mates'>,
  items: readonly ParticipatingBounds[],
): boolean {
  const n = items.length;
  if (n <= 1) return true;

  const mateNeighbors = new Map<string, Set<string>>();
  for (const mate of doc.mates ?? []) {
    const a = mate.a?.part;
    const b = mate.b?.part;
    if (!a || !b || a === b) continue;
    let setA = mateNeighbors.get(a);
    if (!setA) { setA = new Set(); mateNeighbors.set(a, setA); }
    setA.add(b);
    let setB = mateNeighbors.get(b);
    if (!setB) { setB = new Set(); mateNeighbors.set(b, setB); }
    setB.add(a);
  }

  const visited = new Uint8Array(n);
  const queue: number[] = [0];
  visited[0] = 1;
  let seen = 1;

  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    const curItem = items[cur];
    const matedOwners = mateNeighbors.get(curItem.owner);
    for (let next = 0; next < n; next++) {
      if (visited[next]) continue;
      const nextItem = items[next];
      const sameInstance = curItem.owner !== BASE && curItem.owner === nextItem.owner;
      const mated = matedOwners?.has(nextItem.owner) ?? false;
      if (sameInstance || mated || boundsTouch(curItem, nextItem)) {
        visited[next] = 1;
        queue.push(next);
        seen++;
      }
    }
  }

  return seen === n;
}

/**
 * Compute Studio's live stability health signal for the active document.
 *
 * - Skips disconnected multi-body documents where a single combined-CoM / single-datum
 *   tipping check is physically invalid (fixes false `✗ 1 fail` badges on multi-body
 *   strict-valid models such as `02-sweep` and `04-revolve-gear-thread`).
 * - Marks unrequested checks (`advisory: true` when no stability requirement is defined)
 *   so valid B-Rep parts without a stability spec never surface a false red `fail` badge.
 */
export function computeLiveStability(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  instanceBodies?: ReadonlyMap<string, { bodies: BodyResult[] }>,
): StabilityHealthInput | null {
  if (!bodies.length) return null;
  try {
    const visibleInstances = (doc.instances ?? []).filter(inst => !inst.hidden);
    const participatingBounds: ParticipatingBounds[] = [];
    for (const body of bodies) {
      if (!isQualifiedSolidBody(body)) continue;
      participatingBounds.push({
        owner: BASE,
        min: body.mesh.bounds.min,
        max: body.mesh.bounds.max,
      });
    }

    let placedMap: Map<string, readonly BodyResult[]> | undefined;
    if (visibleInstances.length > 0) {
      // Multi-part assembly: include already-evaluated placed instances instead of testing the base part in isolation (#1082).
      if (!instanceBodies) return null;
      placedMap = new Map<string, readonly BodyResult[]>();
      for (const inst of visibleInstances) {
        const entry = instanceBodies.get(inst.id);
        if (!entry?.bodies.length) return null;
        if (entry.bodies.some(b => b.massRef !== undefined)) return null;
        placedMap.set(inst.id, entry.bodies);
        for (const placed of entry.bodies) {
          if (!isQualifiedSolidBody(placed)) continue;
          participatingBounds.push({
            owner: inst.id,
            min: placed.mesh.bounds.min,
            max: placed.mesh.bounds.max,
          });
        }
      }
    }

    if (!participatingBounds.length) return null;
    if (!areStabilityBodiesConnected(doc, participatingBounds)) return null;

    const res = placedMap
      ? evaluateDocStability(doc, bodies, { includeInstances: true, placedInstanceBodies: placedMap })
      : evaluateDocStability(doc, bodies, { includeInstances: false });
    if (!res) return null;

    const hasStabilityRequirement = (doc.requirements ?? []).some(
      req => req.check && 'kind' in req.check && req.check.kind === 'stability',
    );
    return {
      status: res.status,
      marginMm: res.marginMm,
      totalMassKg: res.totalMassKg,
      bodyIds: res.bodyIds,
      advisory: !hasStabilityRequirement,
    };
  } catch {
    return null;
  }
}
