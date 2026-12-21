import { CadPartLimits } from '@barocss/cad';
import { sewSpec, type RawNurbsSurface } from '@barocss/cad/api';
import type { ModelNode, StudioDoc } from '../doc/types';
import { directNow } from './directModule';
import { sewTrimRegion } from './sewTrim';
import { refusal } from './refusal';

export const SEW_TOLERANCE_LABEL = 'Tolerance (0: automatic)';

export interface SewSnapshot { surfaces: readonly RawNurbsSurface[]; names: readonly string[] }
export interface SewSnapshotContext { readonly doc: StudioDoc; readonly direct?: readonly string[]; readonly sewSnapshot?: SewSnapshot }
const fail = (message: string): never => { throw refusal('VALUE', `Sew: ${message}`); };

function capture(snapshot: SewSnapshot): SewSnapshot {
  const spec = sewSpec(snapshot.surfaces, { tol: 0 });
  const names = snapshot.names;
  if (!Array.isArray(names) || Object.getPrototypeOf(names) !== Array.prototype || names.length !== spec.surfaces.length || Reflect.ownKeys(names).length !== names.length + 1) return fail('names must match the ordered surfaces.');
  const copy: string[] = [];
  for (let i = 0; i < names.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(names, String(i));
    if (!descriptor || !('value' in descriptor) || typeof descriptor.value !== 'string') return fail('each surface name must be text.');
    copy.push(descriptor.value);
  }
  return { surfaces: spec.surfaces, names: copy };
}

/** Capture whole supports in selection order, without live source references. */
export function sewSnapshot(ctx: SewSnapshotContext): SewSnapshot {
  if (ctx.sewSnapshot) return capture(ctx.sewSnapshot);
  const ids = ctx.direct;
  if (!ids || ids.length < 2 || ids.length > 64 || new Set(ids).size !== ids.length) return fail('pick 2 to 64 distinct whole surfaces.');
  const direct = ctx.doc.direct;
  if (!direct) return fail('pick current surfaces.');
  const objects: NonNullable<typeof direct>['objects'] = [];
  for (const id of ids) {
    let match: typeof objects[number] | undefined;
    for (const object of direct.objects) {
      if (object.id !== id) continue;
      if (match) return fail('pick current, unambiguous surfaces.');
      match = object;
    }
    if (!match) return fail('pick current, unambiguous surfaces.');
    objects.push(match);
  }
  // Check every original trim container before source compilation or support access.
  const regions = objects.map(object => {
    const region = sewTrimRegion(object.trims);
    if (!region) return fail('select whole surfaces or single rectangular inside trims. Inspect unsupported boundaries before using Untrim.');
    return region;
  });
  for (const object of objects) {
    if (!Object.hasOwn(direct.sources, object.source) || typeof direct.sources[object.source] !== 'string') return fail('a surface source is missing.');
  }
  const D = directNow();
  if (!D) return fail('the surface tools are loading; try again.');
  const surfaces: RawNurbsSurface[] = [], names: string[] = [];
  for (const object of objects) {
    let match: ReturnType<typeof D.modelOf>['objects'][number] | undefined;
    for (const geometry of D.modelOf(direct.sources[object.source]).objects) {
      if (geometry.id !== object.geometry) continue;
      if (match) return fail('pick current source surfaces.');
      match = geometry;
    }
    if (!match || match.kind !== 'surface') return fail('pick current source surfaces.');
    const region = regions[surfaces.length];
    if (region !== 'whole') match = D.sewRegionSurface(match, region);
    surfaces.push({ degreeU: match.degreeU, degreeV: match.degreeV, knotsU: match.knotsU, knotsV: match.knotsV, controlPoints: match.controlPoints, weights: match.weights });
    names.push(object.name);
  }
  return capture({ surfaces, names });
}

/** The editor uses the same scalar tolerance admission as the public facade. */
export function sewTolerance(surfaces: readonly RawNurbsSurface[], value: number): number {
  return sewSpec(surfaces, { tol: value }).values.tol;
}

export function sewNode(snapshot: SewSnapshot, tol: number): Extract<ModelNode, { kind: 'sew' }> {
  const owned = capture(snapshot), spec = sewSpec(owned.surfaces, { tol });
  return { kind: 'sew', names: [...owned.names], surfaces: spec.surfaces as Extract<ModelNode, { kind: 'sew' }>['surfaces'], ...(spec.values.tol > 0 ? { tolerance: spec.values.tol } : {}) };
}

export function sewNodeProblem(node: Record<string, unknown>): string | null {
  try {
    if (node.targets !== undefined) {
      const targets = node.targets;
      const maxSewTargets = CadPartLimits.sewTargets ?? 256;
      if (
        !Array.isArray(targets)
        || Object.getPrototypeOf(targets) !== Array.prototype
        || targets.length < 2
        || targets.length > maxSewTargets
        || Reflect.ownKeys(targets).length !== targets.length + 1
      ) {
        return `Sew: targets must be 2 to ${maxSewTargets} sheet body references.`;
      }
      const seen = new Set<string>();
      for (let i = 0; i < targets.length; i++) {
        const desc = Object.getOwnPropertyDescriptor(targets, String(i));
        const t = desc && 'value' in desc ? desc.value : undefined;
        if (
          !t || typeof t !== 'object'
          || typeof (t as { node?: unknown }).node !== 'number'
          || !Number.isInteger((t as { node: number }).node)
          || (t as { node: number }).node < 0
          || typeof (t as { side?: unknown }).side !== 'string'
          || (t as { side: string }).side.length === 0
        ) {
          return 'Sew: each target must be a valid body reference.';
        }
        const key = `${(t as { node: number }).node}:${(t as { side: string }).side}`;
        if (seen.has(key)) return 'Sew: target body references must be distinct.';
        seen.add(key);
      }
      const names = node.names;
      if (
        !Array.isArray(names)
        || Object.getPrototypeOf(names) !== Array.prototype
        || names.length !== targets.length
        || Reflect.ownKeys(names).length !== names.length + 1
      ) {
        return 'Sew: names must match the ordered sheet targets.';
      }
      for (let i = 0; i < names.length; i++) {
        const desc = Object.getOwnPropertyDescriptor(names, String(i));
        if (!desc || !('value' in desc) || typeof desc.value !== 'string') return 'Sew: each surface name must be text.';
      }
      const tol = node.tolerance === undefined ? 0 : node.tolerance;
      if (typeof tol !== 'number' || !Number.isFinite(tol) || tol < 0 || tol > 1) return 'Sew tolerance must be between 0 and 1 mm.';
      return null;
    }
    sewNode({ surfaces: node.surfaces as readonly RawNurbsSurface[], names: node.names as string[] }, node.tolerance === undefined ? 0 : node.tolerance as number);
    return null;
  }
  catch (error) { return error instanceof Error ? error.message : String(error); }
}
