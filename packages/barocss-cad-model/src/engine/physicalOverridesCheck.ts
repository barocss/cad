// Document-wide COTS physicalOverride & collisionOverride validator shared by load (migrate.ts) & Safe Save (container.ts) (#3877).
import {
  validateCollisionOverride,
  validatePhysicalOverride,
  type PhysicalValidationIssueCode,
} from '../doc/physicalOverride';

export interface PhysicalOverrideDocumentProblem {
  readonly code: PhysicalValidationIssueCode;
  readonly message: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Recursively validates all body-, instance-, and instance-look-level physical/collision overrides in a StudioDoc. */
export function checkDocumentPhysicalOverrides(
  raw: Record<string, unknown>,
  scope = 'doc',
): PhysicalOverrideDocumentProblem | null {
  if (isRecord(raw.bodies)) {
    for (const [bodyKey, look] of Object.entries(raw.bodies)) {
      if (!isRecord(look)) continue;
      if (look.physicalOverride !== undefined) {
        const issues = validatePhysicalOverride(look.physicalOverride, `${scope}.bodies.${bodyKey}.physicalOverride`);
        if (issues.length > 0) return { code: issues[0].code, message: issues[0].message };
      }
      if (look.collisionOverride !== undefined) {
        const issues = validateCollisionOverride(look.collisionOverride, `${scope}.bodies.${bodyKey}.collisionOverride`);
        if (issues.length > 0) return { code: issues[0].code, message: issues[0].message };
      }
    }
  }
  if (Array.isArray(raw.instances)) {
    for (let i = 0; i < raw.instances.length; i++) {
      const inst = raw.instances[i];
      if (!isRecord(inst)) continue;
      const label = typeof inst.id === 'string' && inst.id ? inst.id : `instances[${i}]`;
      if (inst.physicalOverride !== undefined) {
        const issues = validatePhysicalOverride(inst.physicalOverride, `${scope}.instances.${label}.physicalOverride`);
        if (issues.length > 0) return { code: issues[0].code, message: issues[0].message };
      }
      if (inst.collisionOverride !== undefined) {
        const issues = validateCollisionOverride(inst.collisionOverride, `${scope}.instances.${label}.collisionOverride`);
        if (issues.length > 0) return { code: issues[0].code, message: issues[0].message };
      }
      if (isRecord(inst.looks)) {
        for (const [lookKey, look] of Object.entries(inst.looks)) {
          if (!isRecord(look)) continue;
          if (look.physicalOverride !== undefined) {
            const issues = validatePhysicalOverride(look.physicalOverride, `${scope}.instances.${label}.looks.${lookKey}.physicalOverride`);
            if (issues.length > 0) return { code: issues[0].code, message: issues[0].message };
          }
          if (look.collisionOverride !== undefined) {
            const issues = validateCollisionOverride(look.collisionOverride, `${scope}.instances.${label}.looks.${lookKey}.collisionOverride`);
            if (issues.length > 0) return { code: issues[0].code, message: issues[0].message };
          }
        }
      }
      if (isRecord(inst.doc)) {
        const nested = checkDocumentPhysicalOverrides(inst.doc, `${scope}.instances.${label}.doc`);
        if (nested) return nested;
      }
    }
  }
  return null;
}
