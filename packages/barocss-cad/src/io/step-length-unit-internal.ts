import { stepRefuse, type StepEntity, type StepValue } from './step-parse-internal.js';

const SI_METRE_PREFIX_TO_MM: Readonly<Record<string, number>> = {
  PICO: 1e-9,
  NANO: 1e-6,
  MICRO: 1e-3,
  MILLI: 1,
  CENTI: 10,
  DECI: 100,
  DECA: 1e4,
  HECTO: 1e5,
  KILO: 1e6,
};

const scaledStepDataMaps = new WeakSet<ReadonlyMap<number, StepEntity>>();

function refIdOf(v: StepValue | undefined): number | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && 'ref' in v && typeof v.ref === 'number'
    ? v.ref
    : null;
}

function enumOf(v: StepValue | undefined): string | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && 'enum' in v && typeof v.enum === 'string'
    ? v.enum
    : null;
}

function partsOf(e: StepEntity): readonly { readonly type: string; readonly args: StepValue[] }[] {
  return e.parts ?? [{ type: e.type, args: e.args }];
}

function resolveLengthUnitEntityToMM(
  data: ReadonlyMap<number, StepEntity>,
  entityId: number,
  visited: Set<number>,
): number {
  if (visited.has(entityId)) {
    return stepRefuse(`cyclic CONVERSION_BASED_UNIT reference at #${entityId}`);
  }
  const entity = data.get(entityId);
  if (!entity) {
    return stepRefuse(`referenced LENGTH_UNIT #${entityId} is missing`);
  }
  const parts = partsOf(entity);
  if (!parts.some(p => p.type === 'LENGTH_UNIT')) {
    return stepRefuse(`unit #${entityId} is not a LENGTH_UNIT`);
  }

  visited.add(entityId);
  try {
    const conv = parts.find(p => p.type === 'CONVERSION_BASED_UNIT');
    if (conv) {
      const measureRef = refIdOf(conv.args[1]);
      if (measureRef === null) {
        return stepRefuse(`CONVERSION_BASED_UNIT #${entityId} requires a LENGTH_MEASURE_WITH_UNIT reference`);
      }
      const measureEntity = data.get(measureRef);
      if (!measureEntity) {
        return stepRefuse(`CONVERSION_BASED_UNIT #${entityId} references missing entity #${measureRef}`);
      }
      const lmw = partsOf(measureEntity).find(p => p.type === 'LENGTH_MEASURE_WITH_UNIT');
      if (!lmw || lmw.args.length < 2) {
        return stepRefuse(`CONVERSION_BASED_UNIT #${entityId} requires LENGTH_MEASURE_WITH_UNIT at #${measureRef}`);
      }
      const rawVal = lmw.args[0];
      let factor: number | null = null;
      if (typeof rawVal === 'number') {
        factor = rawVal;
      } else if (
        rawVal !== null
        && typeof rawVal === 'object'
        && !Array.isArray(rawVal)
        && 'type' in rawVal
        && rawVal.type === 'LENGTH_MEASURE'
        && Array.isArray(rawVal.args)
        && rawVal.args.length === 1
        && typeof rawVal.args[0] === 'number'
      ) {
        factor = rawVal.args[0];
      }
      if (factor === null || !Number.isFinite(factor) || !(factor > 0)) {
        return stepRefuse(`LENGTH_MEASURE_WITH_UNIT #${measureRef} requires a finite positive length factor`);
      }
      const baseRef = refIdOf(lmw.args[1]);
      if (baseRef === null) {
        return stepRefuse(`LENGTH_MEASURE_WITH_UNIT #${measureRef} requires a base LENGTH_UNIT reference`);
      }
      const baseToMM = resolveLengthUnitEntityToMM(data, baseRef, visited);
      const total = factor * baseToMM;
      if (!Number.isFinite(total) || !(total > 0)) {
        return stepRefuse(`CONVERSION_BASED_UNIT #${entityId} produced a non-finite length scale`);
      }
      return total;
    }

    const si = parts.find(p => p.type === 'SI_UNIT');
    if (si) {
      const unitName = enumOf(si.args[1]);
      if (unitName !== 'METRE') {
        return stepRefuse(`unsupported SI_UNIT length unit ${unitName ?? 'unknown'} at #${entityId}`);
      }
      if (si.args[0] === null) {
        return 1000;
      }
      const prefix = enumOf(si.args[0]);
      if (prefix !== null && Object.prototype.hasOwnProperty.call(SI_METRE_PREFIX_TO_MM, prefix)) {
        return SI_METRE_PREFIX_TO_MM[prefix]!;
      }
      return stepRefuse(`unsupported SI_UNIT length prefix ${prefix ?? String(si.args[0])} at #${entityId}`);
    }

    return stepRefuse(`unsupported LENGTH_UNIT declaration at #${entityId}`);
  } finally {
    visited.delete(entityId);
  }
}

/**
 * Resolves the active length scale factor (STEP length unit -> millimetres) from
 * `GLOBAL_UNIT_ASSIGNED_CONTEXT` declarations.
 *
 * Returns `1` when no `GLOBAL_UNIT_ASSIGNED_CONTEXT` declaring a `LENGTH_UNIT` is present
 * (preserving compatibility with minimal synthetic STEP snippets). Refuses unsupported,
 * non-positive, cyclic, ambiguous, or conflicting `LENGTH_UNIT` declarations.
 */
export function resolveStepLengthScaleToMM(data: ReadonlyMap<number, StepEntity>): number {
  const scales: number[] = [];

  for (const entity of data.values()) {
    const parts = partsOf(entity);
    for (const part of parts) {
      if (part.type !== 'GLOBAL_UNIT_ASSIGNED_CONTEXT') continue;
      const unitList = part.args[0];
      if (!Array.isArray(unitList)) continue;

      const contextScales: number[] = [];
      for (const item of unitList) {
        const rid = refIdOf(item);
        if (rid === null) continue;
        const unitEntity = data.get(rid);
        if (!unitEntity) continue;
        if (!partsOf(unitEntity).some(p => p.type === 'LENGTH_UNIT')) continue;
        contextScales.push(resolveLengthUnitEntityToMM(data, rid, new Set()));
      }

      if (contextScales.length === 0) continue;
      const first = contextScales[0]!;
      for (let i = 1; i < contextScales.length; i++) {
        if (Math.abs(contextScales[i]! - first) > 1e-12 * Math.max(1, first)) {
          return stepRefuse('ambiguous LENGTH_UNIT declarations in GLOBAL_UNIT_ASSIGNED_CONTEXT');
        }
      }
      scales.push(first);
    }
  }

  if (scales.length === 0) return 1;
  const primary = scales[0]!;
  for (let i = 1; i < scales.length; i++) {
    if (Math.abs(scales[i]! - primary) > 1e-12 * Math.max(1, primary)) {
      return stepRefuse('conflicting LENGTH_UNIT declarations across GLOBAL_UNIT_ASSIGNED_CONTEXT entries');
    }
  }
  return primary;
}

function scaleNumber(v: StepValue | undefined, s: number): StepValue | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v * s : v;
}

function scalePointArray(v: StepValue | undefined, s: number): StepValue | undefined {
  if (!Array.isArray(v)) return v;
  let changed = false;
  const out = v.map(item => {
    if (typeof item === 'number' && Number.isFinite(item)) {
      changed = true;
      return item * s;
    }
    return item;
  });
  return changed ? out : v;
}

function scalePartArgs(type: string, args: StepValue[], s: number): StepValue[] | null {
  switch (type) {
    case 'CARTESIAN_POINT': {
      const scaled = scalePointArray(args[1], s);
      if (scaled === args[1]) return null;
      const next = args.slice();
      next[1] = scaled!;
      return next;
    }
    case 'COORDINATES_LIST': {
      const pts = args[2];
      if (!Array.isArray(pts)) return null;
      const nextPts = pts.map(p => (Array.isArray(p) ? scalePointArray(p, s)! : p));
      const next = args.slice();
      next[2] = nextPts;
      return next;
    }
    case 'CIRCLE':
    case 'CYLINDRICAL_SURFACE':
    case 'SPHERICAL_SURFACE':
    case 'CONICAL_SURFACE':
    case 'OFFSET_SURFACE':
    case 'VECTOR': {
      const scaled = scaleNumber(args[2], s);
      if (scaled === args[2]) return null;
      const next = args.slice();
      next[2] = scaled!;
      return next;
    }
    case 'ELLIPSE':
    case 'TOROIDAL_SURFACE': {
      const a = scaleNumber(args[2], s);
      const b = scaleNumber(args[3], s);
      if (a === args[2] && b === args[3]) return null;
      const next = args.slice();
      next[2] = a!;
      next[3] = b!;
      return next;
    }
    case 'UNCERTAINTY_MEASURE_WITH_UNIT': {
      const m = args[0];
      if (
        m !== null
        && typeof m === 'object'
        && !Array.isArray(m)
        && 'type' in m
        && m.type === 'LENGTH_MEASURE'
        && Array.isArray(m.args)
        && m.args.length === 1
        && typeof m.args[0] === 'number'
        && Number.isFinite(m.args[0])
      ) {
        const next = args.slice();
        next[0] = { type: m.type, args: [m.args[0] * s] };
        return next;
      }
      return null;
    }
    default:
      return null;
  }
}

/**
 * Returns a copy of `data` with all length-bearing STEP entities scaled to millimetres.
 * When `scale === 1` (or `data` was already scaled), returns `data` unchanged with zero allocation.
 */
export function scaleStepDataToMillimetres(
  data: Map<number, StepEntity>,
  scale: number,
): Map<number, StepEntity> {
  if (scaledStepDataMaps.has(data) || Math.abs(scale - 1) <= 1e-15) {
    return data;
  }
  const scaled = new Map<number, StepEntity>();
  for (const [id, entity] of data) {
    if (entity.parts) {
      let anyChanged = false;
      const nextParts = entity.parts.map(part => {
        const nextArgs = scalePartArgs(part.type, part.args, scale);
        if (!nextArgs) return part;
        anyChanged = true;
        return { type: part.type, args: nextArgs };
      });
      scaled.set(
        id,
        anyChanged
          ? { ...entity, parts: nextParts }
          : entity,
      );
    } else {
      const nextArgs = scalePartArgs(entity.type, entity.args, scale);
      scaled.set(
        id,
        nextArgs
          ? { ...entity, args: nextArgs }
          : entity,
      );
    }
  }
  scaledStepDataMaps.add(scaled);
  return scaled;
}
