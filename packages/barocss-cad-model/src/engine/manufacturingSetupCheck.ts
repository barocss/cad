// Structural validation & non-throwing diagnostics for StudioDoc.manufacturingSetups (#3901).
// Structural checker is shared symmetrically between readStudioDocValue (migrate.ts) and Safe Save (container.ts).
import type {
  ManufacturingCallout,
  ManufacturingDiagnostic,
  ManufacturingModifier,
  ManufacturingSetup,
  ManufacturingSetupMode,
} from '../doc/manufacturingSetupTypes';
import type { CadModelCode } from './refusal';

export interface ManufacturingSetupDocumentProblem {
  readonly code: CadModelCode;
  readonly message: string;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_MODES = new Set<ManufacturingSetupMode>(['fdm', 'laser', 'cnc', 'weld']);
const VALID_BRIDGE_STATES = new Set(['auto', 'on', 'off']);
const VALID_MODIFIER_KINDS = new Set([
  'support-enforcer',
  'support-blocker',
  'infill',
  'wall-count',
  'filament',
  'laser-engrave',
  'laser-kerf',
]);
const VALID_CALLOUT_KINDS = new Set([
  'surface-roughness',
  'kerf',
  'fit-tolerance',
  'thread-note',
  'draft-note',
  'weld-note',
  'process-note',
]);
const VALID_ANCHOR_KINDS = new Set(['face', 'edge', 'hole']);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isVec3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x));

/**
 * Validates container-level structural integrity of `manufacturingSetups` on a raw `StudioDoc`
 * (recursively across placed instances). Used symmetrically by both load (`migrate.ts`) and Safe Save (`container.ts`).
 * Unresolved TopoKeys are NOT fatal at save/load time so models remain editable and emit diagnostics at evaluation time.
 */
export function checkDocumentManufacturingSetups(
  raw: Record<string, unknown>,
  scope = 'doc',
  depth = 0,
): ManufacturingSetupDocumentProblem | null {
  if (depth > 32) return null;

  if (raw.manufacturingSetups !== undefined) {
    if (!Array.isArray(raw.manufacturingSetups)) {
      return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups must be an array.` };
    }
    const seenIds = new Set<string>();
    for (let i = 0; i < raw.manufacturingSetups.length; i++) {
      const entry = raw.manufacturingSetups[i];
      if (!isRecord(entry)) {
        return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups[${i}] must be an object.` };
      }
      if (typeof entry.id !== 'string' || !entry.id.trim() || FORBIDDEN_KEYS.has(entry.id)) {
        return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups[${i}].id must be a non-empty string.` };
      }
      if (seenIds.has(entry.id)) {
        return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups: duplicate setup id "${entry.id}".` };
      }
      seenIds.add(entry.id);
      if (typeof entry.name !== 'string' || !entry.name.trim()) {
        return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.name must be a non-empty string.` };
      }
      if (typeof entry.mode !== 'string' || !VALID_MODES.has(entry.mode as ManufacturingSetupMode)) {
        return {
          code: 'MFG_SETUP_INVALID',
          message: `${scope}.manufacturingSetups.${entry.id}.mode must be one of "fdm", "laser", "cnc", "weld" (got ${JSON.stringify(entry.mode)}).`,
        };
      }
      if (entry.active !== undefined && typeof entry.active !== 'boolean') {
        return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.active must be a boolean.` };
      }
      if (entry.sacrificialBridges !== undefined) {
        if (!Array.isArray(entry.sacrificialBridges)) {
          return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.sacrificialBridges must be an array.` };
        }
        for (let b = 0; b < entry.sacrificialBridges.length; b++) {
          const br = entry.sacrificialBridges[b];
          if (!isRecord(br) || typeof br.holeKey !== 'string' || !br.holeKey.trim()) {
            return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.sacrificialBridges[${b}].holeKey must be a non-empty string.` };
          }
          if (typeof br.state !== 'string' || !VALID_BRIDGE_STATES.has(br.state)) {
            return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.sacrificialBridges[${b}].state must be "auto", "on", or "off".` };
          }
        }
      }
      if (entry.modifiers !== undefined) {
        if (!Array.isArray(entry.modifiers)) {
          return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.modifiers must be an array.` };
        }
        const seenModIds = new Set<string>();
        for (let m = 0; m < entry.modifiers.length; m++) {
          const mod = entry.modifiers[m];
          if (!isRecord(mod) || typeof mod.id !== 'string' || !mod.id.trim() || FORBIDDEN_KEYS.has(mod.id)) {
            return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.modifiers[${m}].id must be a non-empty string.` };
          }
          if (seenModIds.has(mod.id)) {
            return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.modifiers: duplicate modifier id "${mod.id}".` };
          }
          seenModIds.add(mod.id);
          if (typeof mod.kind !== 'string' || !VALID_MODIFIER_KINDS.has(mod.kind)) {
            return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.modifiers.${mod.id}.kind is invalid.` };
          }
          if (!isRecord(mod.volume) || (mod.volume.kind !== 'box' && mod.volume.kind !== 'cylinder' && mod.volume.kind !== 'face-region')) {
            return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.modifiers.${mod.id}.volume must have kind "box", "cylinder", or "face-region".` };
          }
          if (mod.volume.kind === 'box') {
            if (!isVec3(mod.volume.center) || !isVec3(mod.volume.size)) {
              return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.modifiers.${mod.id}.volume box requires finite [x, y, z] center and size.` };
            }
            if (mod.volume.rotation !== undefined && !isVec3(mod.volume.rotation)) {
              return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.modifiers.${mod.id}.volume box rotation must be a finite [rx, ry, rz] vector.` };
            }
          } else if (mod.volume.kind === 'cylinder') {
            if (!isVec3(mod.volume.origin) || !isVec3(mod.volume.axis)) {
              return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.modifiers.${mod.id}.volume cylinder requires finite [x, y, z] origin and axis.` };
            }
          } else if (mod.volume.kind === 'face-region') {
            if (typeof mod.volume.faceKey !== 'string' || !mod.volume.faceKey.trim()) {
              return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.modifiers.${mod.id}.volume face-region requires a non-empty string faceKey.` };
            }
          }
        }
      }
      if (entry.callouts !== undefined) {
        if (!Array.isArray(entry.callouts)) {
          return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.callouts must be an array.` };
        }
        const seenCallIds = new Set<string>();
        for (let c = 0; c < entry.callouts.length; c++) {
          const callout = entry.callouts[c];
          if (!isRecord(callout) || typeof callout.id !== 'string' || !callout.id.trim() || FORBIDDEN_KEYS.has(callout.id)) {
            return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.callouts[${c}].id must be a non-empty string.` };
          }
          if (seenCallIds.has(callout.id)) {
            return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.callouts: duplicate callout id "${callout.id}".` };
          }
          seenCallIds.add(callout.id);
          if (typeof callout.kind !== 'string' || !VALID_CALLOUT_KINDS.has(callout.kind)) {
            return { code: 'MFG_SETUP_INVALID', message: `${scope}.manufacturingSetups.${entry.id}.callouts.${callout.id}.kind is invalid.` };
          }
          if (
            !isRecord(callout.anchor) ||
            typeof callout.anchor.kind !== 'string' ||
            !VALID_ANCHOR_KINDS.has(callout.anchor.kind) ||
            typeof callout.anchor.topoKey !== 'string' ||
            !callout.anchor.topoKey.trim()
          ) {
            return {
              code: 'MFG_SETUP_INVALID',
              message: `${scope}.manufacturingSetups.${entry.id}.callouts.${callout.id}.anchor must specify valid kind and non-empty topoKey.`,
            };
          }
          if (callout.anchor.offsetMM !== undefined && !isVec3(callout.anchor.offsetMM)) {
            return {
              code: 'MFG_SETUP_INVALID',
              message: `${scope}.manufacturingSetups.${entry.id}.callouts.${callout.id}.anchor.offsetMM must be a finite [x, y, z] vector.`,
            };
          }
        }
      }
    }
  }

  if (Array.isArray(raw.instances)) {
    for (let i = 0; i < raw.instances.length; i++) {
      const inst = raw.instances[i];
      if (!isRecord(inst) || !isRecord(inst.doc)) continue;
      const label = typeof inst.id === 'string' && inst.id ? inst.id : `instances[${i}]`;
      const nested = checkDocumentManufacturingSetups(inst.doc, `${scope}.instances.${label}.doc`, depth + 1);
      if (nested) return nested;
    }
  }

  return null;
}

/** Non-throwing diagnostic check of numeric/geometric parameters on a single `ManufacturingSetup`. */
export function diagnoseManufacturingSetupParams(setup: ManufacturingSetup): ManufacturingDiagnostic[] {
  const diagnostics: ManufacturingDiagnostic[] = [];

  if (setup.layerHeightMM !== undefined) {
    if (typeof setup.layerHeightMM !== 'number' || !Number.isFinite(setup.layerHeightMM) || setup.layerHeightMM <= 0) {
      diagnostics.push({
        severity: 'warning',
        code: 'INVALID_LAYER_HEIGHT',
        setupId: setup.id,
        message: `Setup "${setup.name}" (${setup.id}): layerHeightMM must be a finite positive number (got ${String(setup.layerHeightMM)}).`,
      });
    }
  }

  if (setup.nozzleDiameterMM !== undefined) {
    if (typeof setup.nozzleDiameterMM !== 'number' || !Number.isFinite(setup.nozzleDiameterMM) || setup.nozzleDiameterMM <= 0) {
      diagnostics.push({
        severity: 'warning',
        code: 'INVALID_PROCESS_PARAM',
        setupId: setup.id,
        message: `Setup "${setup.name}" (${setup.id}): nozzleDiameterMM must be a finite positive number (got ${String(setup.nozzleDiameterMM)}).`,
      });
    }
  }

  if (setup.buildDirection !== undefined) {
    const valid = isVec3(setup.buildDirection) && Math.hypot(setup.buildDirection[0], setup.buildDirection[1], setup.buildDirection[2]) > 1e-12;
    if (!valid) {
      diagnostics.push({
        severity: 'warning',
        code: 'INVALID_BUILD_DIRECTION',
        setupId: setup.id,
        message: `Setup "${setup.name}" (${setup.id}): buildDirection must be a finite non-zero [x, y, z] vector.`,
      });
    }
  }

  if (setup.kerfMM !== undefined && (typeof setup.kerfMM !== 'number' || !Number.isFinite(setup.kerfMM) || setup.kerfMM < 0)) {
    diagnostics.push({
      severity: 'warning',
      code: 'INVALID_PROCESS_PARAM',
      setupId: setup.id,
      message: `Setup "${setup.name}" (${setup.id}): kerfMM must be a finite number >= 0 (got ${String(setup.kerfMM)}).`,
    });
  }

  if (setup.minToolRadiusMM !== undefined && (typeof setup.minToolRadiusMM !== 'number' || !Number.isFinite(setup.minToolRadiusMM) || setup.minToolRadiusMM <= 0)) {
    diagnostics.push({
      severity: 'warning',
      code: 'INVALID_PROCESS_PARAM',
      setupId: setup.id,
      message: `Setup "${setup.name}" (${setup.id}): minToolRadiusMM must be a finite positive number (got ${String(setup.minToolRadiusMM)}).`,
    });
  }

  if (setup.stockAllowanceMM !== undefined && (typeof setup.stockAllowanceMM !== 'number' || !Number.isFinite(setup.stockAllowanceMM) || setup.stockAllowanceMM < 0)) {
    diagnostics.push({
      severity: 'warning',
      code: 'INVALID_PROCESS_PARAM',
      setupId: setup.id,
      message: `Setup "${setup.name}" (${setup.id}): stockAllowanceMM must be a finite number >= 0 (got ${String(setup.stockAllowanceMM)}).`,
    });
  }

  for (const mod of setup.modifiers ?? []) {
    diagnostics.push(...diagnoseModifier(setup.id, mod));
  }

  for (const callout of setup.callouts ?? []) {
    diagnostics.push(...diagnoseCallout(setup.id, callout));
  }

  return diagnostics;
}

function diagnoseModifier(setupId: string, mod: ManufacturingModifier): ManufacturingDiagnostic[] {
  const out: ManufacturingDiagnostic[] = [];
  if (!isRecord(mod) || !isRecord(mod.volume)) {
    out.push({
      severity: 'warning',
      code: 'INVALID_MODIFIER_VOLUME',
      setupId,
      targetId: isRecord(mod) && typeof mod.id === 'string' ? mod.id : undefined,
      message: 'Modifier volume must be a valid box, cylinder, or face-region object.',
    });
    return out;
  }
  if (mod.volume.kind === 'box') {
    if (!isVec3(mod.volume.center) || !isVec3(mod.volume.size) || mod.volume.size.some(s => s <= 0)) {
      out.push({
        severity: 'warning',
        code: 'INVALID_MODIFIER_VOLUME',
        setupId,
        targetId: mod.id,
        message: `Modifier "${mod.id}": box volume requires finite center and positive size [sx, sy, sz].`,
      });
    }
    if (mod.volume.rotation !== undefined && !isVec3(mod.volume.rotation)) {
      out.push({
        severity: 'warning',
        code: 'INVALID_MODIFIER_VOLUME',
        setupId,
        targetId: mod.id,
        message: `Modifier "${mod.id}": box rotation must be 3 finite Euler degrees.`,
      });
    }
  } else if (mod.volume.kind === 'cylinder') {
    const axisOk = isVec3(mod.volume.axis) && Math.hypot(mod.volume.axis[0], mod.volume.axis[1], mod.volume.axis[2]) > 1e-12;
    if (!isVec3(mod.volume.origin) || !axisOk || !Number.isFinite(mod.volume.radius) || mod.volume.radius <= 0 || !Number.isFinite(mod.volume.height) || mod.volume.height <= 0) {
      out.push({
        severity: 'warning',
        code: 'INVALID_MODIFIER_VOLUME',
        setupId,
        targetId: mod.id,
        message: `Modifier "${mod.id}": cylinder volume requires finite origin, non-zero axis, and positive radius & height.`,
      });
    }
  } else if (mod.volume.kind === 'face-region') {
    if (typeof mod.volume.faceKey !== 'string' || !mod.volume.faceKey.trim()) {
      out.push({
        severity: 'warning',
        code: 'INVALID_MODIFIER_VOLUME',
        setupId,
        targetId: mod.id,
        message: `Modifier "${mod.id}": face-region volume requires a non-empty faceKey.`,
      });
    }
    if (mod.volume.offsetMM !== undefined && (typeof mod.volume.offsetMM !== 'number' || !Number.isFinite(mod.volume.offsetMM))) {
      out.push({
        severity: 'warning',
        code: 'INVALID_MODIFIER_VOLUME',
        setupId,
        targetId: mod.id,
        message: `Modifier "${mod.id}": face-region offsetMM must be finite.`,
      });
    }
    if (mod.volume.depthMM !== undefined && (typeof mod.volume.depthMM !== 'number' || !Number.isFinite(mod.volume.depthMM) || mod.volume.depthMM <= 0)) {
      out.push({
        severity: 'warning',
        code: 'INVALID_MODIFIER_VOLUME',
        setupId,
        targetId: mod.id,
        message: `Modifier "${mod.id}": face-region depthMM must be finite and > 0.`,
      });
    }
  }

  if (mod.infillDensityPct !== undefined && (!Number.isFinite(mod.infillDensityPct) || mod.infillDensityPct < 0 || mod.infillDensityPct > 100)) {
    out.push({
      severity: 'warning',
      code: 'INVALID_MODIFIER_SETTING',
      setupId,
      targetId: mod.id,
      message: `Modifier "${mod.id}": infillDensityPct must be in [0, 100] (got ${String(mod.infillDensityPct)}).`,
    });
  }
  if (mod.wallLoops !== undefined && (!Number.isInteger(mod.wallLoops) || mod.wallLoops < 1)) {
    out.push({
      severity: 'warning',
      code: 'INVALID_MODIFIER_SETTING',
      setupId,
      targetId: mod.id,
      message: `Modifier "${mod.id}": wallLoops must be an integer >= 1 (got ${String(mod.wallLoops)}).`,
    });
  }
  if (mod.filamentSlot !== undefined && (!Number.isInteger(mod.filamentSlot) || mod.filamentSlot < 1 || mod.filamentSlot > 16)) {
    out.push({
      severity: 'warning',
      code: 'INVALID_MODIFIER_SETTING',
      setupId,
      targetId: mod.id,
      message: `Modifier "${mod.id}": filamentSlot must be an integer in [1, 16] (got ${String(mod.filamentSlot)}).`,
    });
  }
  if (mod.kerfMM !== undefined && (!Number.isFinite(mod.kerfMM) || mod.kerfMM < 0)) {
    out.push({
      severity: 'warning',
      code: 'INVALID_MODIFIER_SETTING',
      setupId,
      targetId: mod.id,
      message: `Modifier "${mod.id}": kerfMM must be finite and >= 0 (got ${String(mod.kerfMM)}).`,
    });
  }
  return out;
}

function diagnoseCallout(setupId: string, callout: ManufacturingCallout): ManufacturingDiagnostic[] {
  const out: ManufacturingDiagnostic[] = [];
  if (!isRecord(callout) || !isRecord(callout.anchor)) {
    out.push({
      severity: 'warning',
      code: 'INVALID_CALLOUT_VALUE',
      setupId,
      targetId: isRecord(callout) && typeof callout.id === 'string' ? callout.id : undefined,
      message: 'Callout must specify a valid anchor object.',
    });
    return out;
  }
  const topoKey = typeof callout.anchor.topoKey === 'string' ? callout.anchor.topoKey : undefined;
  if (callout.anchor.offsetMM !== undefined && !isVec3(callout.anchor.offsetMM)) {
    out.push({
      severity: 'warning',
      code: 'INVALID_CALLOUT_VALUE',
      setupId,
      targetId: callout.id,
      topoKey,
      message: `Callout "${callout.id}": anchor.offsetMM must be a finite [x, y, z] vector.`,
    });
  }
  if (callout.raUm !== undefined && (!Number.isFinite(callout.raUm) || callout.raUm <= 0)) {
    out.push({
      severity: 'warning',
      code: 'INVALID_CALLOUT_VALUE',
      setupId,
      targetId: callout.id,
      topoKey: callout.anchor.topoKey,
      message: `Callout "${callout.id}": raUm must be a finite positive number (got ${String(callout.raUm)}).`,
    });
  }
  if (callout.rzUm !== undefined && (!Number.isFinite(callout.rzUm) || callout.rzUm <= 0)) {
    out.push({
      severity: 'warning',
      code: 'INVALID_CALLOUT_VALUE',
      setupId,
      targetId: callout.id,
      topoKey: callout.anchor.topoKey,
      message: `Callout "${callout.id}": rzUm must be a finite positive number (got ${String(callout.rzUm)}).`,
    });
  }
  if (callout.kerfMM !== undefined && (!Number.isFinite(callout.kerfMM) || callout.kerfMM < 0)) {
    out.push({
      severity: 'warning',
      code: 'INVALID_CALLOUT_VALUE',
      setupId,
      targetId: callout.id,
      topoKey: callout.anchor.topoKey,
      message: `Callout "${callout.id}": kerfMM must be finite and >= 0 (got ${String(callout.kerfMM)}).`,
    });
  }
  if (callout.nominalMM !== undefined && (!Number.isFinite(callout.nominalMM) || callout.nominalMM <= 0)) {
    out.push({
      severity: 'warning',
      code: 'INVALID_CALLOUT_VALUE',
      setupId,
      targetId: callout.id,
      topoKey: callout.anchor.topoKey,
      message: `Callout "${callout.id}": nominalMM must be a finite positive number (got ${String(callout.nominalMM)}).`,
    });
  }
  if (callout.plusToleranceMM !== undefined && !Number.isFinite(callout.plusToleranceMM)) {
    out.push({
      severity: 'warning',
      code: 'INVALID_CALLOUT_VALUE',
      setupId,
      targetId: callout.id,
      topoKey: callout.anchor.topoKey,
      message: `Callout "${callout.id}": plusToleranceMM must be finite (got ${String(callout.plusToleranceMM)}).`,
    });
  }
  if (callout.minusToleranceMM !== undefined && !Number.isFinite(callout.minusToleranceMM)) {
    out.push({
      severity: 'warning',
      code: 'INVALID_CALLOUT_VALUE',
      setupId,
      targetId: callout.id,
      topoKey: callout.anchor.topoKey,
      message: `Callout "${callout.id}": minusToleranceMM must be finite (got ${String(callout.minusToleranceMM)}).`,
    });
  }
  if (callout.draftAngleDeg !== undefined && (!Number.isFinite(callout.draftAngleDeg) || callout.draftAngleDeg <= 0 || callout.draftAngleDeg >= 90)) {
    out.push({
      severity: 'warning',
      code: 'INVALID_CALLOUT_VALUE',
      setupId,
      targetId: callout.id,
      topoKey: callout.anchor.topoKey,
      message: `Callout "${callout.id}": draftAngleDeg must be strictly in (0, 90) (got ${String(callout.draftAngleDeg)}).`,
    });
  }
  return out;
}
