// Shared document-level validator for linkedDesigns, occurrence parameterOverrides, and instanceMirrors (#3870).
// Invoked symmetrically by both readStudioDocValue (migrate.ts) and Safe Save (container.ts).
import type { CadModelCode } from './refusal';

export interface LinkedDesignDocumentProblem {
  readonly code: CadModelCode;
  readonly message: string;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isFinite3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x));

function checkParamOverrides(
  raw: unknown,
  field: string,
): LinkedDesignDocumentProblem | null {
  if (raw === undefined) return null;
  if (!isRecord(raw)) {
    return { code: 'OCCURRENCE_CONFIG_INVALID', message: `${field} must be a plain record of parameter name -> finite number.` };
  }
  for (const [k, v] of Object.entries(raw)) {
    if (!k.trim() || FORBIDDEN_KEYS.has(k)) {
      return { code: 'OCCURRENCE_CONFIG_INVALID', message: `${field} contains invalid parameter key ${JSON.stringify(k)}.` };
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return { code: 'OCCURRENCE_CONFIG_INVALID', message: `${field}.${k} must be a finite number (got ${String(v)}).` };
    }
  }
  return null;
}

/** Validates a single `InstanceMirror` plane specification (`'xy' | 'xz' | 'yz'` or `{ origin, normal }`). */
export function mirrorPlaneProblem(plane: unknown, label: string): string | null {
  if (plane === 'xy' || plane === 'xz' || plane === 'yz') return null;
  if (isRecord(plane)) {
    if (!isFinite3(plane.origin)) return `${label}: plane.origin must be [x, y, z] finite numbers in mm.`;
    if (!isFinite3(plane.normal) || !plane.normal.some(v => v !== 0)) {
      return `${label}: plane.normal must be a non-zero [nx, ny, nz] finite vector.`;
    }
    return null;
  }
  return `${label}: plane must be "xy", "xz", "yz", or { origin: [x,y,z], normal: [nx,ny,nz] }.`;
}

/** Recursively validates `linkedDesigns`, `instanceMirrors`, and occurrence `parameterOverrides` / `linkedDesign` fields. */
export function checkDocumentLinkedDesignsAndMirrors(
  raw: Record<string, unknown>,
  scope = 'doc',
  depth = 0,
): LinkedDesignDocumentProblem | null {
  if (depth > 32) return null;

  if (raw.linkedDesigns !== undefined) {
    if (!isRecord(raw.linkedDesigns)) {
      return { code: 'LINKED_DESIGN_INVALID', message: `${scope}.linkedDesigns must be an object map.` };
    }
    for (const [key, entry] of Object.entries(raw.linkedDesigns)) {
      if (!key.trim() || FORBIDDEN_KEYS.has(key)) {
        return { code: 'LINKED_DESIGN_INVALID', message: `${scope}.linkedDesigns contains reserved/empty key ${JSON.stringify(key)}.` };
      }
      if (!isRecord(entry)) {
        return { code: 'LINKED_DESIGN_INVALID', message: `${scope}.linkedDesigns.${key} must be an object.` };
      }
      if (typeof entry.id !== 'string' || !entry.id.trim()) {
        return { code: 'LINKED_DESIGN_INVALID', message: `${scope}.linkedDesigns.${key}.id must be a non-empty string.` };
      }
      if (typeof entry.name !== 'string' || !entry.name.trim()) {
        return { code: 'LINKED_DESIGN_INVALID', message: `${scope}.linkedDesigns.${key}.name must be a non-empty string.` };
      }
      if (typeof entry.rev !== 'string' || !entry.rev.trim()) {
        return { code: 'LINKED_DESIGN_INVALID', message: `${scope}.linkedDesigns.${key}.rev must be a non-empty string.` };
      }
      if (typeof entry.digest !== 'string' || !entry.digest.trim()) {
        return { code: 'LINKED_DESIGN_INVALID', message: `${scope}.linkedDesigns.${key}.digest must be a non-empty string.` };
      }
      if (!isRecord(entry.doc) || entry.doc.format !== 'barocss-cad-model' || !Array.isArray(entry.doc.nodes)) {
        return { code: 'LINKED_DESIGN_INVALID', message: `${scope}.linkedDesigns.${key}.doc must be a valid StudioDoc.` };
      }
      const nested = checkDocumentLinkedDesignsAndMirrors(entry.doc, `${scope}.linkedDesigns.${key}.doc`, depth + 1);
      if (nested) return nested;
    }
  }

  if (raw.instanceMirrors !== undefined) {
    if (!Array.isArray(raw.instanceMirrors)) {
      return { code: 'MIRROR_VALUE', message: `${scope}.instanceMirrors must be an array.` };
    }
    const seenIds = new Set<string>();
    for (let i = 0; i < raw.instanceMirrors.length; i++) {
      const m = raw.instanceMirrors[i];
      if (!isRecord(m)) {
        return { code: 'MIRROR_VALUE', message: `${scope}.instanceMirrors[${i}] must be an object.` };
      }
      if (typeof m.id !== 'string' || !m.id.trim() || FORBIDDEN_KEYS.has(m.id)) {
        return { code: 'MIRROR_VALUE', message: `${scope}.instanceMirrors[${i}].id must be a non-empty string.` };
      }
      if (seenIds.has(m.id)) {
        return { code: 'MIRROR_VALUE', message: `${scope}.instanceMirrors: duplicate mirror id "${m.id}".` };
      }
      seenIds.add(m.id);
      if (typeof m.seed !== 'string' || !m.seed.trim()) {
        return { code: 'MIRROR_VALUE', message: `${scope}.instanceMirrors.${m.id}.seed must be a non-empty occurrence id.` };
      }
      const planeErr = mirrorPlaneProblem(m.plane, `${scope}.instanceMirrors.${m.id}`);
      if (planeErr) return { code: 'MIRROR_VALUE', message: planeErr };
      if (m.handed !== undefined && typeof m.handed !== 'boolean') {
        return { code: 'MIRROR_VALUE', message: `${scope}.instanceMirrors.${m.id}.handed must be a boolean.` };
      }
    }
  }

  if (Array.isArray(raw.instances)) {
    for (let i = 0; i < raw.instances.length; i++) {
      const inst = raw.instances[i];
      if (!isRecord(inst)) continue;
      const label = typeof inst.id === 'string' && inst.id ? inst.id : `instances[${i}]`;
      const poErr = checkParamOverrides(inst.parameterOverrides, `${scope}.instances.${label}.parameterOverrides`);
      if (poErr) return poErr;
      if (inst.linkedDesign !== undefined) {
        if (!isRecord(inst.linkedDesign)) {
          return { code: 'LINKED_DESIGN_INVALID', message: `${scope}.instances.${label}.linkedDesign must be an object.` };
        }
        if (typeof inst.linkedDesign.sourceId !== 'string' || !inst.linkedDesign.sourceId.trim()) {
          return { code: 'LINKED_DESIGN_INVALID', message: `${scope}.instances.${label}.linkedDesign.sourceId must be a non-empty string.` };
        }
        if (typeof inst.linkedDesign.sourceDigest !== 'string' || !inst.linkedDesign.sourceDigest.trim()) {
          return { code: 'LINKED_DESIGN_INVALID', message: `${scope}.instances.${label}.linkedDesign.sourceDigest must be a non-empty string.` };
        }
        const ldPoErr = checkParamOverrides(
          inst.linkedDesign.parameterOverrides,
          `${scope}.instances.${label}.linkedDesign.parameterOverrides`,
        );
        if (ldPoErr) return ldPoErr;
      }
      if (isRecord(inst.doc)) {
        const nested = checkDocumentLinkedDesignsAndMirrors(inst.doc, `${scope}.instances.${label}.doc`, depth + 1);
        if (nested) return nested;
      }
    }
  }

  return null;
}
