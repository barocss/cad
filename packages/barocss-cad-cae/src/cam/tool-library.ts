// CAM Tool Library, Persistence & Physics-Backed Feeds/Speeds Recommendation with Provenance (#3745).
// Connects Kienzle cutting-force mechanics, cantilever deflection, Taylor tool life,
// and Altintas 1-DOF chatter stability lobes (`machining-physics.ts`) to CAM toolpath parameters
// and holder-aware clearance validation (`cam-toolpath.ts`, `gcode-release-gate.ts`).

import {
  MACHINING_WORKPIECE_MATERIALS,
  analyzeMillingCuttingPhysics,
  computeChatterStabilityLobes,
  type MachiningMaterialId,
  type MachiningWorkpieceMaterialSpec,
  type MillingCuttingPhysicsResult,
} from '../manufacturing/machining-physics.js';
import type { CamCutParams, CamToolHolderSpec, CamToolKind, CamToolSpec } from './cam-toolpath.js';
import { CNC_SAFETY_CONTRACT_DOC } from './gcode-release-gate.js';

export const CAM_TOOL_LIBRARY_SCHEMA = 'barocss-cam-tool-library-v1' as const;

export type CamLibraryToolKind =
  | 'flat-endmill'
  | 'ball-nose'
  | 'bull-nose'
  | 'chamfer'
  | 'drill'
  | 'v-bit';

export type CamToolSubstrate = 'carbide' | 'hss' | 'cobalt';

export interface CamToolLibraryEntry {
  readonly id: string;
  readonly name: string;
  readonly number: number;
  readonly kind: CamLibraryToolKind;
  readonly diameterMM: number;
  readonly cornerRadiusMM?: number;
  readonly tipAngleDeg?: number;
  readonly flutes: number;
  readonly fluteLengthMM: number;
  readonly shankDiameterMM: number;
  readonly overhangMM: number;
  readonly substrate?: CamToolSubstrate;
  /** Optional holder envelope used directly by clearance & G-code replay validation. */
  readonly holder?: CamToolHolderSpec;
  readonly notes?: string;
}

export interface CamToolLibrary {
  readonly schema: typeof CAM_TOOL_LIBRARY_SCHEMA;
  readonly owner: 'builtin' | 'user';
  readonly name: string;
  readonly tools: readonly CamToolLibraryEntry[];
}

export type CamParamProvenanceSource =
  | 'physics-model'
  | 'material-db'
  | 'assumed'
  | 'user-override';

export interface CamProvenancedValue<T = number> {
  readonly value: T;
  readonly unit: string;
  readonly source: CamParamProvenanceSource;
  readonly basis: string;
}

export type CamCuttingWarningCode =
  | 'EXCESSIVE_DEFLECTION'
  | 'CHATTER_RISK'
  | 'POWER_LIMIT_EXCEEDED'
  | 'TORQUE_LIMIT_EXCEEDED'
  | 'SHORT_TOOL_LIFE'
  | 'FLUTE_LENGTH_EXCEEDED';

export interface CamCuttingWarning {
  readonly code: CamCuttingWarningCode;
  readonly severity: 'warning' | 'critical';
  readonly message: string;
  readonly observed: number;
  readonly limit: number;
  readonly unit: string;
}

export interface CamMachineEnvelopeLimits {
  readonly minSpindleRpm?: number;
  readonly maxSpindleRpm?: number;
  readonly maxSpindlePowerKW?: number;
  readonly maxSpindleTorqueNm?: number;
  readonly maxAllowedDeflectionMM?: number;
  /** Dominant spindle-tool bending natural frequency fn in Hz (default: 900 Hz). */
  readonly naturalFrequencyHz?: number;
  /** Modal damping ratio zeta (default: 0.03). */
  readonly dampingRatio?: number;
  /** Modal stiffness k at tool tip in N/m (default: 8e6 N/m). */
  readonly modalStiffnessNPerM?: number;
}

export interface CamFeedsSpeedsRequest {
  readonly tool: CamToolLibraryEntry;
  readonly material: MachiningMaterialId | MachiningWorkpieceMaterialSpec;
  readonly axialDepthMM?: number;
  readonly radialEngagementMM?: number;
  readonly spindleRpmOverride?: number;
  readonly feedPerToothOverrideMM?: number;
  readonly feedRateOverrideMMPerMin?: number;
  readonly plungeFactor?: number;
  readonly safeZMM?: number;
  /** Target Taylor tool life in minutes when computing recommended cutting speed (default: 45 min). */
  readonly targetToolLifeMin?: number;
  readonly machineLimits?: CamMachineEnvelopeLimits;
}

export interface CamChatterSummary {
  readonly unconditionalStableDepthMM: number;
  readonly criticalDepthAtRpmMM: number;
  readonly sweetSpotRpm: number;
  readonly sweetSpotCriticalDepthMM: number;
  readonly stableAtRecommendedDepth: boolean;
}

export interface CamFeedsSpeedsRecommendation {
  readonly toolRef: {
    readonly toolId: string;
    readonly toolNumber: number;
    readonly toolName: string;
  };
  readonly materialId: string;
  readonly materialName: string;
  readonly cutParams: CamCutParams;
  readonly toolSpec: CamToolSpec;
  readonly holder?: CamToolHolderSpec;
  readonly provenance: {
    readonly spindleRpm: CamProvenancedValue<number>;
    readonly surfaceSpeedMPerMin: CamProvenancedValue<number>;
    readonly feedPerToothMM: CamProvenancedValue<number>;
    readonly feedRateMMPerMin: CamProvenancedValue<number>;
    readonly plungeRateMMPerMin: CamProvenancedValue<number>;
    readonly axialDepthMM: CamProvenancedValue<number>;
    readonly radialEngagementMM: CamProvenancedValue<number>;
  };
  readonly physics: MillingCuttingPhysicsResult;
  readonly chatter: CamChatterSummary;
  readonly warnings: readonly CamCuttingWarning[];
  readonly advisoryNotice: string;
}

/** Built-in starter tool rows covering common flat, ball-nose, drill, and chamfer cutters with holders. */
export const BUILTIN_CAM_TOOL_ENTRIES: readonly CamToolLibraryEntry[] = Object.freeze([
  Object.freeze({
    id: 'builtin-flat-6mm-3fl',
    name: '6mm 3-Flute Flat Endmill (Carbide)',
    number: 1,
    kind: 'flat-endmill' as const,
    diameterMM: 6,
    flutes: 3,
    fluteLengthMM: 16,
    shankDiameterMM: 6,
    overhangMM: 24,
    substrate: 'carbide' as const,
    holder: Object.freeze({ diameterMM: 28, lengthMM: 42, fluteLengthMM: 24 }),
    notes: 'General-purpose slotting, pocketing, and contouring.',
  }),
  Object.freeze({
    id: 'builtin-ball-4mm-2fl',
    name: '4mm 2-Flute Ball Nose Endmill (Carbide)',
    number: 2,
    kind: 'ball-nose' as const,
    diameterMM: 4,
    cornerRadiusMM: 2,
    flutes: 2,
    fluteLengthMM: 10,
    shankDiameterMM: 4,
    overhangMM: 20,
    substrate: 'carbide' as const,
    holder: Object.freeze({ diameterMM: 24, lengthMM: 38, fluteLengthMM: 20 }),
    notes: '3D surface finishing and filleted floor passes.',
  }),
  Object.freeze({
    id: 'builtin-drill-5mm-2fl',
    name: '5mm Jobber Drill (Carbide)',
    number: 3,
    kind: 'drill' as const,
    diameterMM: 5,
    tipAngleDeg: 118,
    flutes: 2,
    fluteLengthMM: 26,
    shankDiameterMM: 5,
    overhangMM: 34,
    substrate: 'carbide' as const,
    holder: Object.freeze({ diameterMM: 24, lengthMM: 40, fluteLengthMM: 34 }),
    notes: 'General peck drilling.',
  }),
  Object.freeze({
    id: 'builtin-chamfer-6mm-90deg',
    name: '6mm 90deg Chamfer / V-Bit (Carbide)',
    number: 4,
    kind: 'chamfer' as const,
    diameterMM: 6,
    tipAngleDeg: 90,
    flutes: 2,
    fluteLengthMM: 8,
    shankDiameterMM: 6,
    overhangMM: 22,
    substrate: 'carbide' as const,
    holder: Object.freeze({ diameterMM: 28, lengthMM: 42, fluteLengthMM: 22 }),
    notes: 'Edge deburring and 45deg chamfers.',
  }),
]);

function validateToolEntry(entry: CamToolLibraryEntry): void {
  if (!entry || typeof entry !== 'object') {
    throw new RangeError('Tool library entry must be an object');
  }
  if (!entry.id || typeof entry.id !== 'string' || !entry.id.trim()) {
    throw new RangeError('Tool library entry requires a non-empty string id');
  }
  if (!entry.name || typeof entry.name !== 'string' || !entry.name.trim()) {
    throw new RangeError(`Tool '${entry.id}' requires a non-empty name`);
  }
  if (!Number.isInteger(entry.number) || entry.number < 1) {
    throw new RangeError(`Tool '${entry.id}' requires a positive integer tool number`);
  }
  const validKinds: readonly CamLibraryToolKind[] = [
    'flat-endmill',
    'ball-nose',
    'bull-nose',
    'chamfer',
    'drill',
    'v-bit',
  ];
  if (!validKinds.includes(entry.kind)) {
    throw new RangeError(`Tool '${entry.id}' has unsupported kind '${String(entry.kind)}'`);
  }
  if (!Number.isFinite(entry.diameterMM) || !(entry.diameterMM > 0)) {
    throw new RangeError(`Tool '${entry.id}' requires positive finite diameterMM`);
  }
  if (!Number.isInteger(entry.flutes) || entry.flutes < 1) {
    throw new RangeError(`Tool '${entry.id}' requires positive integer flutes`);
  }
  if (!Number.isFinite(entry.fluteLengthMM) || !(entry.fluteLengthMM > 0)) {
    throw new RangeError(`Tool '${entry.id}' requires positive finite fluteLengthMM`);
  }
  if (!Number.isFinite(entry.shankDiameterMM) || !(entry.shankDiameterMM > 0)) {
    throw new RangeError(`Tool '${entry.id}' requires positive finite shankDiameterMM`);
  }
  if (!Number.isFinite(entry.overhangMM) || !(entry.overhangMM > 0)) {
    throw new RangeError(`Tool '${entry.id}' requires positive finite overhangMM`);
  }
  if (entry.holder) {
    if (
      !Number.isFinite(entry.holder.diameterMM) || !(entry.holder.diameterMM > 0) ||
      !Number.isFinite(entry.holder.lengthMM) || !(entry.holder.lengthMM > 0) ||
      (entry.holder.fluteLengthMM !== undefined && (!Number.isFinite(entry.holder.fluteLengthMM) || entry.holder.fluteLengthMM < 0))
    ) {
      throw new RangeError(`Tool '${entry.id}' has invalid holder dimensions`);
    }
  }
}

export function createDefaultToolLibrary(name = 'Default CAM Tool Library'): CamToolLibrary {
  return {
    schema: CAM_TOOL_LIBRARY_SCHEMA,
    owner: 'builtin',
    name,
    tools: BUILTIN_CAM_TOOL_ENTRIES.map(t => ({ ...t, ...(t.holder ? { holder: { ...t.holder } } : {}) })),
  };
}

export function createToolLibrary(
  tools: readonly CamToolLibraryEntry[],
  options: { readonly name?: string; readonly owner?: 'builtin' | 'user' } = {},
): CamToolLibrary {
  const seenIds = new Set<string>();
  const validated: CamToolLibraryEntry[] = [];
  for (const t of tools) {
    validateToolEntry(t);
    if (seenIds.has(t.id)) {
      throw new RangeError(`Duplicate tool id '${t.id}' in tool library`);
    }
    seenIds.add(t.id);
    validated.push({ ...t, ...(t.holder ? { holder: { ...t.holder } } : {}) });
  }
  return {
    schema: CAM_TOOL_LIBRARY_SCHEMA,
    owner: options.owner ?? 'user',
    name: options.name ?? 'User CAM Tool Library',
    tools: validated,
  };
}

export function upsertLibraryTool(
  library: CamToolLibrary,
  entry: CamToolLibraryEntry,
): CamToolLibrary {
  validateToolEntry(entry);
  const copy: CamToolLibraryEntry = { ...entry, ...(entry.holder ? { holder: { ...entry.holder } } : {}) };
  const idx = library.tools.findIndex(t => t.id === entry.id);
  const nextTools = idx >= 0
    ? [...library.tools.slice(0, idx), copy, ...library.tools.slice(idx + 1)]
    : [...library.tools, copy];
  return {
    ...library,
    owner: 'user',
    tools: nextTools,
  };
}

export function removeLibraryTool(library: CamToolLibrary, toolId: string): CamToolLibrary {
  return {
    ...library,
    owner: 'user',
    tools: library.tools.filter(t => t.id !== toolId),
  };
}

export function resolveLibraryTool(library: CamToolLibrary, toolId: string): CamToolLibraryEntry {
  const found = library.tools.find(t => t.id === toolId);
  if (!found) {
    throw new RangeError(`Tool '${toolId}' not found in tool library '${library.name}'`);
  }
  return found;
}

export function toCamToolSpec(entry: CamToolLibraryEntry): CamToolSpec {
  const mappedKind: CamToolKind =
    entry.kind === 'ball-nose' || entry.kind === 'bull-nose' || entry.kind === 'drill'
      ? entry.kind
      : 'flat-endmill';
  return {
    number: entry.number,
    kind: mappedKind,
    diameterMM: entry.diameterMM,
    ...(entry.cornerRadiusMM !== undefined ? { cornerRadiusMM: entry.cornerRadiusMM } : {}),
    flutes: entry.flutes,
    fluteLengthMM: entry.fluteLengthMM,
  };
}

export function serializeToolLibrary(library: CamToolLibrary): string {
  return JSON.stringify(library, null, 2);
}

export function deserializeToolLibrary(json: string): CamToolLibrary {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    throw new RangeError(`Invalid tool library JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new RangeError('Tool library JSON must be an object');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== CAM_TOOL_LIBRARY_SCHEMA) {
    throw new RangeError(`Unsupported tool library schema '${String(obj.schema)}'`);
  }
  if (!Array.isArray(obj.tools)) {
    throw new RangeError('Tool library JSON requires a tools array');
  }
  const owner = obj.owner === 'builtin' ? 'builtin' : 'user';
  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name : 'User CAM Tool Library';
  return createToolLibrary(obj.tools as CamToolLibraryEntry[], { name, owner });
}

function resolveMaterialSpec(
  material: MachiningMaterialId | MachiningWorkpieceMaterialSpec,
): MachiningWorkpieceMaterialSpec {
  if (typeof material === 'string') {
    const found = MACHINING_WORKPIECE_MATERIALS[material];
    if (!found) {
      throw new RangeError(`Unknown machining material '${String(material)}'`);
    }
    return found;
  }
  return material;
}

function baselineChipLoadRatio(materialId: string): number {
  switch (materialId) {
    case 'aluminum-6061':
    case 'brass-c360':
      return 0.008; // ~0.048 mm/tooth at D=6mm
    case 'gray-cast-iron':
      return 0.006;
    case 'steel-1045':
      return 0.0055;
    case 'alloy-steel-4140':
    case 'stainless-304':
      return 0.0045;
    case 'titanium-ti6al4v':
      return 0.0035;
    default:
      return 0.005;
  }
}

function substrateModulusMPa(substrate: CamToolSubstrate | undefined): number {
  return substrate === 'hss' || substrate === 'cobalt' ? 210_000 : 580_000;
}

/**
 * Recommends spindle speed, table feed rate, and plunge rate for a library tool + workpiece material
 * using Taylor tool-life, Kienzle cutting-force mechanics, cantilever deflection, and Altintas
 * 1-DOF regenerative chatter stability lobes, attaching provenance to every parameter (#3745).
 */
export function recommendCuttingParameters(
  request: CamFeedsSpeedsRequest,
): CamFeedsSpeedsRecommendation {
  const { tool } = request;
  validateToolEntry(tool);
  const mat = resolveMaterialSpec(request.material);
  const limits = request.machineLimits ?? {};
  const D = tool.diameterMM;
  const flutes = tool.flutes;
  const targetLifeMin = request.targetToolLifeMin ?? 45;
  if (!Number.isFinite(targetLifeMin) || !(targetLifeMin > 0)) {
    throw new RangeError('targetToolLifeMin must be a finite positive number');
  }

  const isSoftMaterial = mat.id === 'aluminum-6061' || mat.id === 'brass-c360';
  const defaultAp = Math.min(tool.fluteLengthMM * 0.8, D * (isSoftMaterial ? 0.5 : 0.25));
  const defaultAe = D * 0.4;

  const axialDepthMM = request.axialDepthMM ?? defaultAp;
  const radialEngagementMM = request.radialEngagementMM ?? defaultAe;
  if (!Number.isFinite(axialDepthMM) || !(axialDepthMM > 0)) {
    throw new RangeError('axialDepthMM must be finite and positive');
  }
  if (!Number.isFinite(radialEngagementMM) || !(radialEngagementMM > 0) || radialEngagementMM > D + 1e-9) {
    throw new RangeError('radialEngagementMM must be finite and in (0, tool.diameterMM]');
  }

  // 1) Recommended surface speed from Taylor tool-life law: Vc = C * T^(-n)
  const substrateFactor = tool.substrate === 'hss' || tool.substrate === 'cobalt' ? 0.45 : 1.0;
  const taylorVc = mat.taylorC_MPerMin * Math.pow(targetLifeMin, -mat.taylorExponentN) * substrateFactor;
  const minRpm = limits.minSpindleRpm ?? 500;
  const maxRpm = limits.maxSpindleRpm ?? 24_000;
  const rawRecRpm = (1000 * taylorVc) / (Math.PI * D);
  const clampedRecRpm = Math.max(minRpm, Math.min(maxRpm, Math.round(rawRecRpm)));

  const hasRpmOverride = request.spindleRpmOverride !== undefined;
  const spindleRpm = hasRpmOverride ? request.spindleRpmOverride! : clampedRecRpm;
  if (!Number.isFinite(spindleRpm) || !(spindleRpm > 0)) {
    throw new RangeError('spindleRpmOverride must be finite and positive');
  }
  const actualVc = (Math.PI * D * spindleRpm) / 1000;

  // 2) Recommended chip load & feed rate
  const chipRatio = baselineChipLoadRatio(mat.id);
  const defaultFz = Math.max(0.01, Math.min(0.15, D * chipRatio));
  let feedPerToothMM: number;
  let feedRateMMPerMin: number;
  let fzSource: CamParamProvenanceSource;
  let fzBasis: string;
  let feedSource: CamParamProvenanceSource;
  let feedBasis: string;

  if (request.feedRateOverrideMMPerMin !== undefined) {
    feedRateMMPerMin = request.feedRateOverrideMMPerMin;
    if (!Number.isFinite(feedRateMMPerMin) || !(feedRateMMPerMin > 0)) {
      throw new RangeError('feedRateOverrideMMPerMin must be finite and positive');
    }
    feedPerToothMM = feedRateMMPerMin / (spindleRpm * flutes);
    feedSource = 'user-override';
    feedBasis = 'User-specified table feed rate override';
    fzSource = 'user-override';
    fzBasis = 'Derived from user-specified table feed rate override (vf / (rpm * flutes))';
  } else if (request.feedPerToothOverrideMM !== undefined) {
    feedPerToothMM = request.feedPerToothOverrideMM;
    if (!Number.isFinite(feedPerToothMM) || !(feedPerToothMM > 0)) {
      throw new RangeError('feedPerToothOverrideMM must be finite and positive');
    }
    feedRateMMPerMin = spindleRpm * flutes * feedPerToothMM;
    fzSource = 'user-override';
    fzBasis = 'User-specified chip load override';
    feedSource = 'physics-model';
    feedBasis = 'Computed as rpm * flutes * user-override fz';
  } else {
    feedPerToothMM = defaultFz;
    feedRateMMPerMin = spindleRpm * flutes * feedPerToothMM;
    fzSource = 'material-db';
    fzBasis = `Material baseline chip-load ratio (${chipRatio} * D) for ${mat.name}`;
    feedSource = 'physics-model';
    feedBasis = 'Computed as rpm * flutes * recommended fz';
  }

  const plungeFactor = request.plungeFactor ?? 0.35;
  const plungeRateMMPerMin = Math.max(20, feedRateMMPerMin * plungeFactor);
  const safeZMM = request.safeZMM ?? 5;

  // 3) Kienzle cutting-force, deflection & Taylor tool-life evaluation
  const maxAllowedDeflectionMM = limits.maxAllowedDeflectionMM ?? 0.025;
  const physics = analyzeMillingCuttingPhysics({
    material: mat,
    toolDiameterMM: D,
    fluteCount: flutes,
    toolOverhangMM: tool.overhangMM,
    axialDepthMM,
    radialEngagementMM,
    spindleRpm,
    feedPerToothMM,
    toolElasticModulusMPa: substrateModulusMPa(tool.substrate),
    maxSpindlePowerKW: limits.maxSpindlePowerKW,
    maxSpindleTorqueNm: limits.maxSpindleTorqueNm,
    maxAllowedDeflectionMM,
  });

  // 4) Altintas 1-DOF chatter stability lobe evaluation around operating RPM
  const sweepLo = Math.max(500, Math.min(minRpm, spindleRpm * 0.6));
  const sweepHi = Math.max(sweepLo + 500, Math.max(maxRpm, spindleRpm * 1.4));
  const sld = computeChatterStabilityLobes({
    naturalFrequencyHz: limits.naturalFrequencyHz ?? 900,
    dampingRatio: limits.dampingRatio ?? 0.03,
    modalStiffnessNPerM: limits.modalStiffnessNPerM ?? 8e6,
    specificCuttingForceMPa: physics.specificCuttingForceMPa,
    fluteCount: flutes,
    radialImmersionRatio: radialEngagementMM / D,
    minRpm: sweepLo,
    maxRpm: sweepHi,
    sampleCount: 120,
  });

  // Find critical chatter depth nearest to operating spindleRpm
  let nearestPt = sld.stabilityEnvelope[0];
  let bestRpmDist = Infinity;
  for (const pt of sld.stabilityEnvelope) {
    const dist = Math.abs(pt.rpm - spindleRpm);
    if (dist < bestRpmDist) {
      bestRpmDist = dist;
      nearestPt = pt;
    }
  }
  const criticalDepthAtRpmMM = nearestPt ? nearestPt.criticalDepthMM : sld.unconditionalStableDepthMM;
  const stableAtRecommendedDepth = axialDepthMM <= criticalDepthAtRpmMM;

  // 5) Assemble cutting-physics & chatter warnings
  const warnings: CamCuttingWarning[] = [];
  if (physics.toolDeflectionMM > maxAllowedDeflectionMM) {
    warnings.push({
      code: 'EXCESSIVE_DEFLECTION',
      severity: physics.toolDeflectionMM > maxAllowedDeflectionMM * 2 ? 'critical' : 'warning',
      message: `Estimated tool tip deflection (${physics.toolDeflectionMM.toFixed(4)} mm) exceeds limit (${maxAllowedDeflectionMM.toFixed(4)} mm); reduce overhang, axial depth, or radial engagement.`,
      observed: physics.toolDeflectionMM,
      limit: maxAllowedDeflectionMM,
      unit: 'mm',
    });
  }
  if (!stableAtRecommendedDepth) {
    warnings.push({
      code: 'CHATTER_RISK',
      severity: axialDepthMM > criticalDepthAtRpmMM * 1.5 ? 'critical' : 'warning',
      message: `Axial depth (${axialDepthMM.toFixed(2)} mm) exceeds 1-DOF chatter stability limit (${criticalDepthAtRpmMM.toFixed(2)} mm) at ${Math.round(spindleRpm)} RPM; consider reducing stepdown or shifting toward sweet-spot ${Math.round(sld.sweetSpotRpm)} RPM.`,
      observed: axialDepthMM,
      limit: criticalDepthAtRpmMM,
      unit: 'mm',
    });
  }
  if (limits.maxSpindlePowerKW !== undefined && physics.motorSpindlePowerKW > limits.maxSpindlePowerKW) {
    warnings.push({
      code: 'POWER_LIMIT_EXCEEDED',
      severity: 'critical',
      message: `Estimated spindle motor power (${physics.motorSpindlePowerKW.toFixed(2)} kW) exceeds machine limit (${limits.maxSpindlePowerKW.toFixed(2)} kW).`,
      observed: physics.motorSpindlePowerKW,
      limit: limits.maxSpindlePowerKW,
      unit: 'kW',
    });
  }
  if (limits.maxSpindleTorqueNm !== undefined && physics.spindleTorqueNm > limits.maxSpindleTorqueNm) {
    warnings.push({
      code: 'TORQUE_LIMIT_EXCEEDED',
      severity: 'critical',
      message: `Estimated spindle torque (${physics.spindleTorqueNm.toFixed(2)} N*m) exceeds machine limit (${limits.maxSpindleTorqueNm.toFixed(2)} N*m).`,
      observed: physics.spindleTorqueNm,
      limit: limits.maxSpindleTorqueNm,
      unit: 'N*m',
    });
  }
  if (physics.taylorToolLifeMin < 15) {
    warnings.push({
      code: 'SHORT_TOOL_LIFE',
      severity: 'warning',
      message: `Estimated Taylor tool life (${physics.taylorToolLifeMin.toFixed(1)} min) is below 15 min; consider lowering spindle RPM.`,
      observed: physics.taylorToolLifeMin,
      limit: 15,
      unit: 'min',
    });
  }
  if (axialDepthMM > tool.fluteLengthMM) {
    warnings.push({
      code: 'FLUTE_LENGTH_EXCEEDED',
      severity: 'critical',
      message: `Axial depth (${axialDepthMM.toFixed(2)} mm) exceeds tool flute length (${tool.fluteLengthMM.toFixed(2)} mm).`,
      observed: axialDepthMM,
      limit: tool.fluteLengthMM,
      unit: 'mm',
    });
  }

  const cutParams: CamCutParams = {
    spindleRpm,
    feedRateMMPerMin,
    plungeRateMMPerMin,
    safeZMM,
    stepdownMM: axialDepthMM,
    stepoverRatio: Math.min(1, Math.max(0.05, radialEngagementMM / D)),
  };

  return {
    toolRef: {
      toolId: tool.id,
      toolNumber: tool.number,
      toolName: tool.name,
    },
    materialId: mat.id,
    materialName: mat.name,
    cutParams,
    toolSpec: toCamToolSpec(tool),
    ...(tool.holder ? { holder: { ...tool.holder } } : {}),
    provenance: {
      spindleRpm: {
        value: spindleRpm,
        unit: 'RPM',
        source: hasRpmOverride ? 'user-override' : 'physics-model',
        basis: hasRpmOverride
          ? 'User-specified spindle RPM override'
          : `Taylor tool-life target (${targetLifeMin} min) for ${mat.name}, clamped to [${minRpm}, ${maxRpm}] RPM`,
      },
      surfaceSpeedMPerMin: {
        value: actualVc,
        unit: 'm/min',
        source: hasRpmOverride ? 'user-override' : 'material-db',
        basis: hasRpmOverride
          ? 'Derived from user-specified spindle RPM override'
          : `Taylor equation Vc = C * T^(-n) from ${mat.name} material DB`,
      },
      feedPerToothMM: {
        value: feedPerToothMM,
        unit: 'mm/tooth',
        source: fzSource,
        basis: fzBasis,
      },
      feedRateMMPerMin: {
        value: feedRateMMPerMin,
        unit: 'mm/min',
        source: feedSource,
        basis: feedBasis,
      },
      plungeRateMMPerMin: {
        value: plungeRateMMPerMin,
        unit: 'mm/min',
        source: request.plungeFactor !== undefined ? 'user-override' : 'assumed',
        basis: `Plunge factor (${plungeFactor}) * feedRateMMPerMin`,
      },
      axialDepthMM: {
        value: axialDepthMM,
        unit: 'mm',
        source: request.axialDepthMM !== undefined ? 'user-override' : 'assumed',
        basis:
          request.axialDepthMM !== undefined
            ? 'User-specified axial depth of cut'
            : `Default conservative stepdown (${isSoftMaterial ? '0.5*D' : '0.25*D'})`,
      },
      radialEngagementMM: {
        value: radialEngagementMM,
        unit: 'mm',
        source: request.radialEngagementMM !== undefined ? 'user-override' : 'assumed',
        basis:
          request.radialEngagementMM !== undefined
            ? 'User-specified radial width of cut'
            : 'Default 40% radial engagement (0.4*D)',
      },
    },
    physics,
    chatter: {
      unconditionalStableDepthMM: sld.unconditionalStableDepthMM,
      criticalDepthAtRpmMM,
      sweetSpotRpm: sld.sweetSpotRpm,
      sweetSpotCriticalDepthMM: sld.sweetSpotCriticalDepthMM,
      stableAtRecommendedDepth,
    },
    warnings,
    advisoryNotice: `Recommended feeds/speeds are analytical estimates only and must be verified by the operator for the specific machine, workholding, and cutter (${CNC_SAFETY_CONTRACT_DOC}).`,
  };
}
