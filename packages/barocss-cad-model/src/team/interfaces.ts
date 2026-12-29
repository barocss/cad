// The Architect's `interfaces` (A8.2, O34) — the reader, strict contract validator (#4920), and the interfaces' own
// revision — kept free of chat-tool imports so team/bundle.ts, baseline.ts, ecr.ts, and freshness.ts remain cycle-free.
import type { StudioDoc } from '../doc/types';
import type { Envelope, HolePattern, Interfaces } from '../doc/domainTypes';
import { readReferences } from '../engine/datumReferences';
import { isFiniteNum, isObj, isVec3 } from '../util/guards';
import { revisionOf } from '../util/revision';

export type { Envelope, HolePattern, Interfaces } from '../doc/domainTypes';

export type InterfaceContractErrorCode =
  | 'INTERFACE_INVALID_TYPE'
  | 'INTERFACE_VERSION_MISMATCH'
  | 'INTERFACE_DUPLICATE_ID'
  | 'INTERFACE_INVALID_FIELD'
  | 'INTERFACE_INVALID_RANGE'
  | 'INTERFACE_ZERO_VECTOR'
  | 'INTERFACE_UNKNOWN_PART'
  | 'INTERFACE_UNKNOWN_DATUM'
  | 'INTERFACE_UNKNOWN_KEEPOUT';

export interface InterfaceContractError {
  readonly code: InterfaceContractErrorCode;
  readonly path: string;
  readonly message: string;
}

export interface ValidateInterfacesOptions {
  /** Allowed part IDs in the host document (e.g. `base`, `p1`, `p2`). When supplied, unknown part IDs are rejected. */
  readonly knownParts?: Iterable<string>;
  /** Allowed datum IDs from `doc.references.datums`. When supplied, unresolved datum IDs are rejected. */
  readonly knownDatums?: Iterable<string>;
  /** Allowed keepout IDs from `doc.references.keepouts`. When supplied, unresolved keepout IDs are rejected. */
  readonly knownKeepouts?: Iterable<string>;
  /** When true, `undefined` is rejected instead of treated as an empty v1 contract. */
  readonly requireDefined?: boolean;
}

export interface InterfaceContractValidationResult {
  readonly valid: boolean;
  readonly errors: readonly InterfaceContractError[];
  readonly interfaces: Interfaces | null;
}

const EMPTY_INTERFACES = (): Interfaces => ({
  version: 1,
  datums: [],
  keepouts: [],
  holePatterns: [],
  envelopes: [],
  budgets: {},
});

const isNonEmptyStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/**
 * Strictly validates an internal `Interfaces` contract without silently downgrading broken or
 * version-mismatched contracts into an empty contract (#4920).
 */
export function validateInterfacesContract(
  raw: unknown,
  options: ValidateInterfacesOptions = {},
): InterfaceContractValidationResult {
  if (raw === undefined) {
    if (options.requireDefined) {
      return {
        valid: false,
        errors: [{ code: 'INTERFACE_INVALID_TYPE', path: 'interfaces', message: 'interfaces contract is required but missing' }],
        interfaces: null,
      };
    }
    return { valid: true, errors: [], interfaces: EMPTY_INTERFACES() };
  }
  const errors: InterfaceContractError[] = [];
  const push = (code: InterfaceContractErrorCode, path: string, message: string) => {
    errors.push({ code, path, message });
  };

  if (!isObj(raw)) {
    push('INTERFACE_INVALID_TYPE', 'interfaces', 'interfaces must be an object');
    return { valid: false, errors, interfaces: null };
  }
  if (raw.version !== 1) {
    push(
      'INTERFACE_VERSION_MISMATCH',
      'interfaces.version',
      `expected interfaces version 1, received ${String(raw.version)}`,
    );
  }

  const knownParts = options.knownParts ? new Set(options.knownParts) : null;
  const knownDatums = options.knownDatums ? new Set(options.knownDatums) : null;
  const knownKeepouts = options.knownKeepouts ? new Set(options.knownKeepouts) : null;

  // datums
  const datums: string[] = [];
  if (!Array.isArray(raw.datums)) {
    push('INTERFACE_INVALID_TYPE', 'interfaces.datums', 'datums must be an array of datum IDs');
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.datums.length; i++) {
      const id = raw.datums[i];
      const path = `interfaces.datums[${i}]`;
      if (!isNonEmptyStr(id)) {
        push('INTERFACE_INVALID_FIELD', path, 'datum ID must be a non-empty string');
        continue;
      }
      const trimmed = id.trim();
      if (seen.has(trimmed)) {
        push('INTERFACE_DUPLICATE_ID', path, `duplicate datum ID "${trimmed}"`);
        continue;
      }
      seen.add(trimmed);
      if (knownDatums && !knownDatums.has(trimmed)) {
        push('INTERFACE_UNKNOWN_DATUM', path, `referenced datum "${trimmed}" does not exist in document references`);
        continue;
      }
      datums.push(trimmed);
    }
  }

  // keepouts
  const keepouts: string[] = [];
  if (!Array.isArray(raw.keepouts)) {
    push('INTERFACE_INVALID_TYPE', 'interfaces.keepouts', 'keepouts must be an array of keepout IDs');
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.keepouts.length; i++) {
      const id = raw.keepouts[i];
      const path = `interfaces.keepouts[${i}]`;
      if (!isNonEmptyStr(id)) {
        push('INTERFACE_INVALID_FIELD', path, 'keepout ID must be a non-empty string');
        continue;
      }
      const trimmed = id.trim();
      if (seen.has(trimmed)) {
        push('INTERFACE_DUPLICATE_ID', path, `duplicate keepout ID "${trimmed}"`);
        continue;
      }
      seen.add(trimmed);
      if (knownKeepouts && !knownKeepouts.has(trimmed)) {
        push('INTERFACE_UNKNOWN_KEEPOUT', path, `referenced keepout "${trimmed}" does not exist in document references`);
        continue;
      }
      keepouts.push(trimmed);
    }
  }

  // holePatterns
  const holePatterns: HolePattern[] = [];
  if (!Array.isArray(raw.holePatterns)) {
    push('INTERFACE_INVALID_TYPE', 'interfaces.holePatterns', 'holePatterns must be an array');
  } else {
      const seen = new Set<string>();
      for (let i = 0; i < raw.holePatterns.length; i++) {
        const p = raw.holePatterns[i];
        const base = `interfaces.holePatterns[${i}]`;
        if (!isObj(p)) {
          push('INTERFACE_INVALID_TYPE', base, 'hole pattern must be an object');
          continue;
        }
        const id = isNonEmptyStr(p.id) ? p.id.trim() : '';
        if (!id) push('INTERFACE_INVALID_FIELD', `${base}.id`, 'hole pattern id must be a non-empty string');
        else if (seen.has(id)) push('INTERFACE_DUPLICATE_ID', `${base}.id`, `duplicate hole pattern id "${id}"`);
        else seen.add(id);

        if (!isFiniteNum(p.diameter) || p.diameter <= 0) {
          push('INTERFACE_INVALID_RANGE', `${base}.diameter`, `hole pattern "${id || i}" diameter must be finite and > 0 (got ${String(p.diameter)})`);
        }

        if (!isVec3(p.axis)) {
          push('INTERFACE_INVALID_FIELD', `${base}.axis`, `hole pattern "${id || i}" axis must be a finite [x, y, z] vector`);
        } else if (Math.hypot(p.axis[0], p.axis[1], p.axis[2]) <= 1e-12) {
          push('INTERFACE_ZERO_VECTOR', `${base}.axis`, `hole pattern "${id || i}" axis must have non-zero length`);
        }

        const positions: [number, number, number][] = [];
        if (!Array.isArray(p.positions) || p.positions.length === 0) {
          push('INTERFACE_INVALID_FIELD', `${base}.positions`, `hole pattern "${id || i}" must contain at least one [x, y, z] position`);
        } else {
          for (let j = 0; j < p.positions.length; j++) {
            const pos = p.positions[j];
            if (!isVec3(pos)) {
              push('INTERFACE_INVALID_FIELD', `${base}.positions[${j}]`, `hole pattern "${id || i}" position #${j} must be a finite [x, y, z] vector`);
            } else {
              positions.push([pos[0], pos[1], pos[2]]);
            }
          }
        }

        const parts: string[] = [];
        if (!Array.isArray(p.parts)) {
          push('INTERFACE_INVALID_TYPE', `${base}.parts`, `hole pattern "${id || i}" parts must be an array of part IDs`);
        } else {
          for (let j = 0; j < p.parts.length; j++) {
            const partId = p.parts[j];
            if (!isNonEmptyStr(partId)) {
              push('INTERFACE_INVALID_FIELD', `${base}.parts[${j}]`, `hole pattern "${id || i}" part ID must be a non-empty string`);
            } else {
              const trimmed = partId.trim();
              if (knownParts && !knownParts.has(trimmed)) {
                push('INTERFACE_UNKNOWN_PART', `${base}.parts[${j}]`, `hole pattern "${id || i}" references unknown part "${trimmed}"`);
              } else {
                parts.push(trimmed);
              }
            }
          }
        }

      if (id && isFiniteNum(p.diameter) && p.diameter > 0 && isVec3(p.axis) && Math.hypot(...p.axis) > 1e-12 && positions.length > 0) {
        holePatterns.push({
          id,
          diameter: p.diameter,
          axis: [p.axis[0], p.axis[1], p.axis[2]],
          positions,
          parts,
        });
      }
    }
  }

  // envelopes
  const envelopes: Envelope[] = [];
  if (!Array.isArray(raw.envelopes)) {
    push('INTERFACE_INVALID_TYPE', 'interfaces.envelopes', 'envelopes must be an array');
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.envelopes.length; i++) {
      const env = raw.envelopes[i];
      const base = `interfaces.envelopes[${i}]`;
      if (!isObj(env)) {
        push('INTERFACE_INVALID_TYPE', base, 'envelope must be an object');
        continue;
      }
      const id = isNonEmptyStr(env.id) ? env.id.trim() : '';
      if (!id) push('INTERFACE_INVALID_FIELD', `${base}.id`, 'envelope id must be a non-empty string');
      else if (seen.has(id)) push('INTERFACE_DUPLICATE_ID', `${base}.id`, `duplicate envelope id "${id}"`);
      else seen.add(id);

      const part = isNonEmptyStr(env.part) ? env.part.trim() : '';
      if (!part) {
        push('INTERFACE_INVALID_FIELD', `${base}.part`, `envelope "${id || i}" part must be a non-empty string`);
      } else if (knownParts && !knownParts.has(part)) {
        push('INTERFACE_UNKNOWN_PART', `${base}.part`, `envelope "${id || i}" references unknown part "${part}"`);
      }

      const minVal = isVec3(env.min) ? env.min : null;
      const maxVal = isVec3(env.max) ? env.max : null;
      if (!minVal) push('INTERFACE_INVALID_FIELD', `${base}.min`, `envelope "${id || i}" min must be a finite [x, y, z] vector`);
      if (!maxVal) push('INTERFACE_INVALID_FIELD', `${base}.max`, `envelope "${id || i}" max must be a finite [x, y, z] vector`);
      let ordered = true;
      if (minVal && maxVal) {
        for (let k = 0; k < 3; k++) {
          if (minVal[k] > maxVal[k]) {
            ordered = false;
            push(
              'INTERFACE_INVALID_RANGE',
              `${base}.min[${k}]`,
              `envelope "${id || i}" has min[${k}] (${minVal[k]}) > max[${k}] (${maxVal[k]})`,
            );
          }
        }
      }
      if (id && part && minVal && maxVal && ordered) {
        envelopes.push({
          id,
          part,
          min: [minVal[0], minVal[1], minVal[2]],
          max: [maxVal[0], maxVal[1], maxVal[2]],
        });
      }
    }
  }

  // budgets
  const budgets: Interfaces['budgets'] = {};
  if (!isObj(raw.budgets)) {
    push('INTERFACE_INVALID_TYPE', 'interfaces.budgets', 'budgets must be an object');
  } else {
    if (raw.budgets.mass !== undefined) {
      if (!isFiniteNum(raw.budgets.mass) || raw.budgets.mass < 0) {
        push('INTERFACE_INVALID_RANGE', 'interfaces.budgets.mass', `total mass budget must be finite and >= 0 (got ${String(raw.budgets.mass)})`);
      } else {
        budgets.mass = raw.budgets.mass;
      }
    }
    if (raw.budgets.parts !== undefined) {
      if (!isObj(raw.budgets.parts)) {
        push('INTERFACE_INVALID_TYPE', 'interfaces.budgets.parts', 'budgets.parts must be an object mapping partId -> massG');
      } else {
        const partBudgets: Record<string, number> = {};
        for (const [partId, val] of Object.entries(raw.budgets.parts)) {
          const path = `interfaces.budgets.parts.${partId}`;
          if (knownParts && !knownParts.has(partId)) {
            push('INTERFACE_UNKNOWN_PART', path, `mass budget references unknown part "${partId}"`);
            continue;
          }
          if (!isFiniteNum(val) || val < 0) {
            push('INTERFACE_INVALID_RANGE', path, `mass budget for "${partId}" must be finite and >= 0 (got ${String(val)})`);
            continue;
          }
          partBudgets[partId] = val;
        }
        if (Object.keys(partBudgets).length > 0) budgets.parts = partBudgets;
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, interfaces: null };
  }
  return {
    valid: true,
    errors: [],
    interfaces: { version: 1, datums, keepouts, holePatterns, envelopes, budgets },
  };
}

/** Validates `doc.interfaces` against the parts, datums, and keepouts actually declared in `doc`. */
export function validateDocInterfaces(
  doc: StudioDoc,
  options: { requireDefined?: boolean } = {},
): InterfaceContractValidationResult {
  const knownParts = new Set<string>();
  if (doc.nodes.length > 0 || doc.direct) knownParts.add('base');
  for (const inst of doc.instances ?? []) knownParts.add(inst.id);
  const refs = readReferences(doc.references);
  const knownDatums = refs.datums.map(d => d.id);
  const knownKeepouts = refs.keepouts.map(k => k.id);
  return validateInterfacesContract(doc.interfaces, {
    knownParts,
    knownDatums,
    knownKeepouts,
    requireDefined: options.requireDefined,
  });
}

export const readInterfaces = (raw: unknown): Interfaces => {
  const r = raw as Interfaces | undefined;
  return r && r.version === 1
    ? { version: 1, datums: r.datums ?? [], keepouts: r.keepouts ?? [], holePatterns: r.holePatterns ?? [], envelopes: r.envelopes ?? [], budgets: r.budgets ?? {} }
    : EMPTY_INTERFACES();
};

/** The interfaces' own revision (A7.1's hash over them alone: a part's contract). */
export const interfacesRevision = (doc: StudioDoc) =>
  revisionOf({ nodes: [], parameters: {}, interfaces: readInterfaces(doc.interfaces) } as unknown as StudioDoc);

