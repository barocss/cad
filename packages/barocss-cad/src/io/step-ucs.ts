// ISO 10303-21 (AP214 / AP242) semantic Named Coordinate Systems (UCS / named plane datums)
// writer, strict validator, and independent Part 21 reader (#205).
// Uses standard CONSTRUCTIVE_GEOMETRY_REPRESENTATION + CONSTRUCTIVE_GEOMETRY_REPRESENTATION_RELATIONSHIP
// + AXIS2_PLACEMENT_3D entities so semantic user coordinate systems stay strictly separate from
// geometric surface placements and assembly occurrence transforms.
import { BrepError } from '../brep/brep-core.js';
import { cross, dot, len } from '../core/vec3.js';
import type { Point } from '../types.js';
import type { StepEntity, StepValue } from './step-import.js';
import { formatReals, unicodeNameText } from './step-internal.js';

export interface StepNamedCoordinateSystemSpec {
  readonly id: string;
  readonly name: string;
  readonly origin: readonly [number, number, number];
  /** Unit Z axis (plane normal). Must be orthonormal and right-handed with `xAxis`. */
  readonly zAxis: readonly [number, number, number];
  /** Unit X axis in the datum plane. Must be orthonormal and right-handed with `zAxis`. */
  readonly xAxis: readonly [number, number, number];
  /** Explicit owner scope (e.g. `'root'`). */
  readonly owner?: string;
}

export interface StepNamedCoordinateSystemRecord {
  readonly entityId: number;
  readonly cgrEntityId: number;
  readonly id: string;
  readonly name: string;
  readonly owner: string;
  readonly originMM: readonly [number, number, number];
  readonly xAxis: readonly [number, number, number];
  readonly yAxis: readonly [number, number, number];
  readonly zAxis: readonly [number, number, number];
  readonly declaredUnit: 'mm' | 'cm' | 'm' | 'in';
  readonly unitScaleToMM: number;
}

export interface StepInvalidNamedCoordinateSystemEntry {
  readonly entityId: number;
  readonly reason: string;
}

export interface StepNamedCoordinateSystemReport {
  readonly coordinateSystems: readonly StepNamedCoordinateSystemRecord[];
  readonly invalid: readonly StepInvalidNamedCoordinateSystemEntry[];
  readonly declaredUnit: 'mm' | 'cm' | 'm' | 'in' | null;
  readonly unitScaleToMM: number;
}

const BASIS_TOL = 1e-6;

function isFiniteVec3(v: unknown): v is readonly [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x));
}

/**
 * Strictly validates an authored named coordinate system without silent frame repair,
 * silent normalization, or silent left-handed/sheared coercion (#205).
 */
export function validateNamedCoordinateSystemSpec(spec: StepNamedCoordinateSystemSpec): {
  readonly id: string;
  readonly name: string;
  readonly owner: string;
  readonly origin: Point;
  readonly xAxis: Point;
  readonly yAxis: Point;
  readonly zAxis: Point;
} {
  const id = typeof spec.id === 'string' ? spec.id.trim() : '';
  const name = typeof spec.name === 'string' ? spec.name.trim() : '';
  if (!id) throw new BrepError('INPUT', 'STEP UCS: named coordinate system id must be non-empty.');
  if (!name) throw new BrepError('INPUT', `STEP UCS "${id}": display name must be non-empty.`);
  if (!isFiniteVec3(spec.origin)) throw new BrepError('INPUT', `STEP UCS "${id}": origin must be 3 finite numbers.`);
  if (!isFiniteVec3(spec.zAxis)) throw new BrepError('INPUT', `STEP UCS "${id}": zAxis must be 3 finite numbers.`);
  if (!isFiniteVec3(spec.xAxis)) throw new BrepError('INPUT', `STEP UCS "${id}": xAxis must be 3 finite numbers.`);

  const zLen = len(spec.zAxis);
  const xLen = len(spec.xAxis);
  if (Math.abs(zLen - 1) > BASIS_TOL) {
    throw new BrepError('INPUT', `STEP UCS "${id}": zAxis must be unit length (got |z|=${zLen.toFixed(6)}; scaled frames are refused).`);
  }
  if (Math.abs(xLen - 1) > BASIS_TOL) {
    throw new BrepError('INPUT', `STEP UCS "${id}": xAxis must be unit length (got |x|=${xLen.toFixed(6)}; scaled frames are refused).`);
  }
  const xzDot = dot(spec.xAxis, spec.zAxis);
  if (Math.abs(xzDot) > BASIS_TOL) {
    throw new BrepError('INPUT', `STEP UCS "${id}": xAxis and zAxis must be orthogonal (dot=${xzDot.toFixed(6)}; parallel/sheared frames are refused).`);
  }
  const y = cross(spec.zAxis, spec.xAxis);
  const yLen = len(y);
  // det([X, Y, Z]) = dot(X, Y x Z) = dot(Y, Z x X) = |Y|^2
  const det = dot(spec.xAxis, cross(y, spec.zAxis));
  if (Math.abs(yLen - 1) > BASIS_TOL || det < 1 - BASIS_TOL) {
    throw new BrepError('INPUT', `STEP UCS "${id}": basis must be right-handed orthonormal (det=${det.toFixed(6)}).`);
  }
  return {
    id,
    name,
    owner: spec.owner?.trim() || 'root',
    origin: [spec.origin[0], spec.origin[1], spec.origin[2]],
    xAxis: [spec.xAxis[0], spec.xAxis[1], spec.xAxis[2]],
    yAxis: [y[0], y[1], y[2]],
    zAxis: [spec.zAxis[0], spec.zAxis[1], spec.zAxis[2]],
  };
}

/**
 * Writes ISO 10303-21 CONSTRUCTIVE_GEOMETRY_REPRESENTATION + CONSTRUCTIVE_GEOMETRY_REPRESENTATION_RELATIONSHIP
 * + AXIS2_PLACEMENT_3D records for selected named coordinate systems.
 * Atomic: validates EVERY coordinate system before appending any STEP entity.
 */
export function writeNamedCoordinateSystems(
  add: (entity: string) => string,
  primaryRep: string,
  context: string,
  specs: readonly StepNamedCoordinateSystemSpec[],
): void {
  if (!specs.length) return;
  const seenIds = new Set<string>();
  const validated = specs.map(spec => {
    const v = validateNamedCoordinateSystemSpec(spec);
    if (seenIds.has(v.id)) {
      throw new BrepError('INPUT', `STEP UCS: duplicate stable id "${v.id}" in selected named coordinate systems.`);
    }
    seenIds.add(v.id);
    return v;
  });

  for (const ucs of validated) {
    const pt = add(`CARTESIAN_POINT(${unicodeNameText(ucs.name)},(${formatReals(ucs.origin)}))`);
    const zDir = add(`DIRECTION('Z',(${formatReals(ucs.zAxis)}))`);
    const xDir = add(`DIRECTION('X',(${formatReals(ucs.xAxis)}))`);
    const ax = add(`AXIS2_PLACEMENT_3D(${unicodeNameText(ucs.name)},${pt},${zDir},${xDir})`);
    const cgr = add(`CONSTRUCTIVE_GEOMETRY_REPRESENTATION(${unicodeNameText(`UCS:${ucs.id}`)},(${ax}),${context})`);
    add(`CONSTRUCTIVE_GEOMETRY_REPRESENTATION_RELATIONSHIP('named_ucs',${unicodeNameText(ucs.owner)},${primaryRep},${cgr})`);
  }
}

/** Decodes STEP Part 21 string escape sequences (`\X4\...\X0\`, `\X2\...\X0\`, `\X\xx`, `''`, `\\`). */
export function decodeStepPart21String(raw: string): string {
  if (!raw.includes('\\') && !raw.includes("''")) return raw;
  const n = raw.length;
  let out = '';
  let i = 0;
  while (i < n) {
    const ch = raw[i];
    if (ch === "'" && i + 1 < n && raw[i + 1] === "'") {
      out += "'";
      i += 2;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 < n && raw[i + 1] === '\\') {
        out += '\\';
        i += 2;
        continue;
      }
      if (raw.startsWith('\\X4\\', i)) {
        const end = raw.indexOf('\\X0\\', i + 4);
        if (end > i + 4) {
          const hex = raw.slice(i + 4, end);
          if (/^[0-9A-Fa-f]+$/.test(hex)) {
            for (let j = 0; j + 8 <= hex.length; j += 8) {
              const cp = parseInt(hex.slice(j, j + 8), 16);
              if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) out += String.fromCodePoint(cp);
            }
            i = end + 4;
            continue;
          }
        }
      } else if (raw.startsWith('\\X2\\', i)) {
        const end = raw.indexOf('\\X0\\', i + 4);
        if (end > i + 4) {
          const hex = raw.slice(i + 4, end);
          if (/^[0-9A-Fa-f]+$/.test(hex)) {
            for (let j = 0; j + 4 <= hex.length; j += 4) {
              const cu = parseInt(hex.slice(j, j + 4), 16);
              if (Number.isFinite(cu)) out += String.fromCharCode(cu);
            }
            i = end + 4;
            continue;
          }
        }
      } else if (raw.startsWith('\\X\\', i) && i + 5 <= n) {
        const hex = raw.slice(i + 3, i + 5);
        if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 5;
          continue;
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function refIdOf(v: StepValue | undefined): number | null {
  return v && typeof v === 'object' && 'ref' in v ? v.ref : null;
}

function enumOf(v: StepValue | undefined): string | null {
  return v && typeof v === 'object' && 'enum' in v ? v.enum : null;
}

function resolveUnitFromContext(
  data: ReadonlyMap<number, StepEntity>,
  contextRef: number | null,
): { unit: 'mm' | 'cm' | 'm' | 'in'; toMM: number } | null {
  const resolveUnitEntity = (unitRef: number): { unit: 'mm' | 'cm' | 'm' | 'in'; toMM: number } | null => {
    const u = data.get(unitRef);
    if (!u) return null;
    const parts = u.parts ?? [{ type: u.type, args: u.args }];
    const hasLength = parts.some(p => p.type === 'LENGTH_UNIT');
    if (!hasLength) return null;
    const conv = parts.find(p => p.type === 'CONVERSION_BASED_UNIT');
    if (conv && typeof conv.args[0] === 'string' && conv.args[0].toUpperCase().includes('INCH')) {
      return { unit: 'in', toMM: 25.4 };
    }
    const si = parts.find(p => p.type === 'SI_UNIT');
    if (si && enumOf(si.args[1]) === 'METRE') {
      const prefix = enumOf(si.args[0]);
      if (prefix === 'MILLI') return { unit: 'mm', toMM: 1 };
      if (prefix === 'CENTI') return { unit: 'cm', toMM: 10 };
      if (prefix === null && si.args[0] === null) return { unit: 'm', toMM: 1000 };
    }
    return null;
  };

  if (contextRef !== null) {
    const ctx = data.get(contextRef);
    if (ctx) {
      const parts = ctx.parts ?? [{ type: ctx.type, args: ctx.args }];
      const uac = parts.find(p => p.type === 'GLOBAL_UNIT_ASSIGNED_CONTEXT');
      const list = uac?.args[0];
      if (Array.isArray(list)) {
        for (const item of list) {
          const rid = refIdOf(item);
          if (rid !== null) {
            const resolved = resolveUnitEntity(rid);
            if (resolved) return resolved;
          }
        }
      }
    }
  }
  // Prefer active units referenced by a GLOBAL_UNIT_ASSIGNED_CONTEXT before scanning raw unit entities
  // (imperial STEP files define the helper SI MILLI basis before the active CONVERSION_BASED_UNIT('INCH')).
  for (const entity of data.values()) {
    const parts = entity.parts ?? [{ type: entity.type, args: entity.args }];
    const uac = parts.find(p => p.type === 'GLOBAL_UNIT_ASSIGNED_CONTEXT');
    const list = uac?.args[0];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const rid = refIdOf(item);
      if (rid !== null) {
        const resolved = resolveUnitEntity(rid);
        if (resolved) return resolved;
      }
    }
  }
  for (const [id] of data) {
    const resolved = resolveUnitEntity(id);
    if (resolved) return resolved;
  }
  return null;
}

function readNumTriple(v: StepValue | undefined): [number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const a = v[0], b = v[1], c = v[2];
  if (typeof a !== 'number' || typeof b !== 'number' || typeof c !== 'number') return null;
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) return null;
  return [a, b, c];
}

/**
 * Independently reads semantic named coordinate systems ONLY from CONSTRUCTIVE_GEOMETRY_REPRESENTATION
 * entities in parsed Part 21 data (#205).
 * Strictly ignores generic AXIS2_PLACEMENT_3D used by PLANE, CYLINDRICAL_SURFACE, or
 * ADVANCED_BREP_SHAPE_REPRESENTATION. Scales origin ONCE by declared STEP length unit and basis ZERO times.
 */
export function readNamedCoordinateSystemsFromData(
  data: ReadonlyMap<number, StepEntity>,
): StepNamedCoordinateSystemReport {
  const coordinateSystems: StepNamedCoordinateSystemRecord[] = [];
  const invalid: StepInvalidNamedCoordinateSystemEntry[] = [];

  // Map CGR entity id -> owner string from CONSTRUCTIVE_GEOMETRY_REPRESENTATION_RELATIONSHIP (if present).
  const ownerByCgr = new Map<number, string>();
  for (const entity of data.values()) {
    if (entity.type !== 'CONSTRUCTIVE_GEOMETRY_REPRESENTATION_RELATIONSHIP' && entity.type !== 'REPRESENTATION_RELATIONSHIP') continue;
    const rep2 = refIdOf(entity.args[3]);
    if (rep2 === null) continue;
    const relName = typeof entity.args[0] === 'string' ? decodeStepPart21String(entity.args[0]) : '';
    const relDesc = typeof entity.args[1] === 'string' ? decodeStepPart21String(entity.args[1]) : '';
    if (entity.type === 'CONSTRUCTIVE_GEOMETRY_REPRESENTATION_RELATIONSHIP' || relName === 'named_ucs') {
      ownerByCgr.set(rep2, relDesc.trim() || 'root');
    }
  }

  let fileUnit: { unit: 'mm' | 'cm' | 'm' | 'in'; toMM: number } | null = null;
  for (const [cgrEntityId, entity] of data) {
    if (entity.type !== 'CONSTRUCTIVE_GEOMETRY_REPRESENTATION') continue;
    const rawCgrName = typeof entity.args[0] === 'string' ? decodeStepPart21String(entity.args[0]) : '';
    const items = entity.args[1];
    const ctxRef = refIdOf(entity.args[2]);
    const unitInfo = resolveUnitFromContext(data, ctxRef) ?? { unit: 'mm' as const, toMM: 1 };
    if (!fileUnit) fileUnit = unitInfo;

    if (!Array.isArray(items) || items.length === 0) continue;

    for (const item of items) {
      const axRef = refIdOf(item);
      if (axRef === null) continue;
      const ax = data.get(axRef);
      if (!ax || ax.type !== 'AXIS2_PLACEMENT_3D') continue;

      const rawAxName = typeof ax.args[0] === 'string' ? decodeStepPart21String(ax.args[0]).trim() : '';
      const ptRef = refIdOf(ax.args[1]);
      const zRef = refIdOf(ax.args[2]);
      const xRef = refIdOf(ax.args[3]);

      if (!rawAxName) {
        invalid.push({ entityId: axRef, reason: `AXIS2_PLACEMENT_3D #${axRef} has an empty UCS name.` });
        continue;
      }
      if (ptRef === null || zRef === null || xRef === null) {
        invalid.push({ entityId: axRef, reason: `AXIS2_PLACEMENT_3D #${axRef} ("${rawAxName}") is missing origin, axis, or ref_direction (incomplete basis).` });
        continue;
      }
      const ptEnt = data.get(ptRef);
      const zEnt = data.get(zRef);
      const xEnt = data.get(xRef);
      const rawOrigin = ptEnt?.type === 'CARTESIAN_POINT' ? readNumTriple(ptEnt.args[1]) : null;
      const rawZ = zEnt?.type === 'DIRECTION' ? readNumTriple(zEnt.args[1]) : null;
      const rawX = xEnt?.type === 'DIRECTION' ? readNumTriple(xEnt.args[1]) : null;
      if (!rawOrigin || !rawZ || !rawX) {
        invalid.push({ entityId: axRef, reason: `AXIS2_PLACEMENT_3D #${axRef} ("${rawAxName}") has non-finite or missing point/direction tuples.` });
        continue;
      }

      // Scale origin ONCE by declared STEP length unit; scale basis vectors ZERO times!
      const zLen = len(rawZ);
      const xLen = len(rawX);
      if (Math.abs(zLen - 1) > BASIS_TOL || Math.abs(xLen - 1) > BASIS_TOL) {
        invalid.push({ entityId: axRef, reason: `AXIS2_PLACEMENT_3D #${axRef} ("${rawAxName}") has non-unit basis (|z|=${zLen.toFixed(6)}, |x|=${xLen.toFixed(6)}).` });
        continue;
      }
      const xzDot = dot(rawX, rawZ);
      if (Math.abs(xzDot) > BASIS_TOL) {
        invalid.push({ entityId: axRef, reason: `AXIS2_PLACEMENT_3D #${axRef} ("${rawAxName}") has non-orthogonal/parallel X and Z axes (dot=${xzDot.toFixed(6)}).` });
        continue;
      }
      const yAxis = cross(rawZ, rawX);
      const det = dot(rawX, cross(yAxis, rawZ));
      if (Math.abs(len(yAxis) - 1) > BASIS_TOL || det < 1 - BASIS_TOL) {
        invalid.push({ entityId: axRef, reason: `AXIS2_PLACEMENT_3D #${axRef} ("${rawAxName}") is not right-handed orthonormal (det=${det.toFixed(6)}).` });
        continue;
      }

      const stableId = rawCgrName.startsWith('UCS:') && rawCgrName.length > 4
        ? rawCgrName.slice(4)
        : `step_ucs_${axRef}`;
      const owner = ownerByCgr.get(cgrEntityId) ?? 'root';

      coordinateSystems.push({
        entityId: axRef,
        cgrEntityId,
        id: stableId,
        name: rawAxName,
        owner,
        originMM: [rawOrigin[0] * unitInfo.toMM, rawOrigin[1] * unitInfo.toMM, rawOrigin[2] * unitInfo.toMM],
        xAxis: [rawX[0], rawX[1], rawX[2]],
        yAxis: [yAxis[0], yAxis[1], yAxis[2]],
        zAxis: [rawZ[0], rawZ[1], rawZ[2]],
        declaredUnit: unitInfo.unit,
        unitScaleToMM: unitInfo.toMM,
      });
    }
  }

  if (!fileUnit) {
    fileUnit = resolveUnitFromContext(data, null);
  }

  return {
    coordinateSystems,
    invalid,
    declaredUnit: fileUnit?.unit ?? null,
    unitScaleToMM: fileUnit?.toMM ?? 1,
  };
}

/** Transforms a local point `[lx, ly, lz]` (mm) in a named UCS into world coordinates (mm). */
export function transformLocalPointByNamedUcs(
  ucs: Pick<StepNamedCoordinateSystemRecord, 'originMM' | 'xAxis' | 'yAxis' | 'zAxis'>,
  localMM: readonly [number, number, number],
): [number, number, number] {
  return [
    ucs.originMM[0] + ucs.xAxis[0] * localMM[0] + ucs.yAxis[0] * localMM[1] + ucs.zAxis[0] * localMM[2],
    ucs.originMM[1] + ucs.xAxis[1] * localMM[0] + ucs.yAxis[1] * localMM[1] + ucs.zAxis[1] * localMM[2],
    ucs.originMM[2] + ucs.xAxis[2] * localMM[0] + ucs.yAxis[2] * localMM[1] + ucs.zAxis[2] * localMM[2],
  ];
}
