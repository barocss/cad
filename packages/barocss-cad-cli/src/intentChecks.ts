import {
  buildEvidenceReport,
  type EvidenceCheckInput,
  type EvidenceReport,
} from '@barocss/cad';

export type Vec3 = readonly [number, number, number];

export type IntentKind = 'mirror' | 'material_at' | 'empty_at' | 'tool_access';
export type IntentProbeStatus = 'suggested' | 'confirmed';
export type MissingIntentPolicy = 'warn' | 'fail' | 'allow';
export type PointClassification = 'inside' | 'outside' | 'on_boundary';

interface BaseIntentProbe {
  readonly id: string;
  readonly kind: IntentKind;
  readonly label?: string;
  readonly sourceFeatureId?: string;
  readonly status?: IntentProbeStatus;
}

export interface MirrorIntentProbe extends BaseIntentProbe {
  readonly kind: 'mirror';
  readonly planeOrigin: Vec3;
  readonly planeNormal: Vec3;
  readonly maxAsymmetryVolumeMm3: number;
}

export interface MaterialAtIntentProbe extends BaseIntentProbe {
  readonly kind: 'material_at';
  readonly point: Vec3;
  readonly toleranceMm?: number;
}

export interface EmptyAtIntentProbe extends BaseIntentProbe {
  readonly kind: 'empty_at';
  readonly point: Vec3;
  readonly toleranceMm?: number;
}

export interface ToolAccessIntentProbe extends BaseIntentProbe {
  readonly kind: 'tool_access';
  readonly from: Vec3;
  readonly to: Vec3;
  readonly diameterMm: number;
  readonly maxIntrusionVolumeMm3: number;
  readonly includeAssemblyParts?: boolean;
}

export type DesignIntentProbe =
  | MirrorIntentProbe
  | MaterialAtIntentProbe
  | EmptyAtIntentProbe
  | ToolAccessIntentProbe;

export interface IntentFeatureDescriptor {
  readonly id: string;
  readonly type: 'hole' | 'slot' | 'rib' | 'boss' | 'mirror_feature' | string;
  readonly center?: Vec3;
  readonly mirrorPlane?: { readonly origin: Vec3; readonly normal: Vec3 };
  readonly toolAccess?: {
    readonly from: Vec3;
    readonly to: Vec3;
    readonly diameterMm: number;
    readonly includeAssemblyParts?: boolean;
  };
  readonly label?: string;
}

export interface IntentGeometryEvaluator {
  classifyPoint(point: Vec3, toleranceMm?: number): PointClassification;
  measureMirrorAsymmetryVolumeMm3(probe: MirrorIntentProbe): number;
  measureToolAccessIntrusionVolumeMm3(probe: ToolAccessIntentProbe): number;
}

export interface EvaluateDesignIntentsOptions {
  readonly checkerVersion?: string;
  readonly docRevision?: string;
  readonly docCanonical?: string | Uint8Array;
  readonly specCanonical?: string | Uint8Array;
  readonly missingIntentPolicy?: MissingIntentPolicy;
  readonly strict?: boolean;
  readonly featureIds?: readonly string[];
}

export interface IntentCheckResult {
  readonly probeId: string;
  readonly kind: IntentKind;
  readonly status: 'PASS' | 'FAIL' | 'ERROR';
  readonly measuredValue: number | PointClassification | null;
  readonly threshold?: number | PointClassification;
  readonly unit?: string;
  readonly message: string;
  readonly sourceFeatureId?: string;
}

export interface DfmToolAccessLink {
  readonly probeId: string;
  readonly sourceFeatureId?: string;
  readonly diameterMm: number;
  readonly intrusionVolumeMm3: number | null;
  readonly maxIntrusionVolumeMm3: number;
  readonly includeAssemblyParts: boolean;
  readonly accessible: boolean;
}

export interface IntentProbeCoverage {
  readonly totalFeatures: number;
  readonly coveredFeatures: number;
  readonly uncoveredFeatureIds: readonly string[];
  readonly coverageRate: number;
}

export interface IntentEvaluationSummary {
  readonly passed: boolean;
  readonly missingIntentPolicy: MissingIntentPolicy;
  readonly missingIntentTriggered: boolean;
  readonly warnings: readonly string[];
  readonly results: readonly IntentCheckResult[];
  readonly dfmToolAccessChecks: readonly DfmToolAccessLink[];
  readonly probeCoverage: IntentProbeCoverage;
  readonly evidence: EvidenceReport;
}

export class IntentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IntentValidationError';
  }
}

function isFiniteVec3(v: unknown): v is Vec3 {
  return (
    Array.isArray(v)
    && v.length === 3
    && v.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

function vec3Length(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function vec3Distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function validateDesignIntentProbe(probe: DesignIntentProbe): DesignIntentProbe {
  if (!probe || typeof probe !== 'object') {
    throw new IntentValidationError('Intent probe must be an object.');
  }
  if (typeof probe.id !== 'string' || probe.id.trim().length === 0) {
    throw new IntentValidationError('Intent probe requires a non-empty id.');
  }

  switch (probe.kind) {
    case 'mirror': {
      if (!isFiniteVec3(probe.planeOrigin) || !isFiniteVec3(probe.planeNormal)) {
        throw new IntentValidationError(`Mirror probe "${probe.id}" requires finite planeOrigin and planeNormal.`);
      }
      if (vec3Length(probe.planeNormal) <= 1e-9) {
        throw new IntentValidationError(`Mirror probe "${probe.id}" planeNormal must be non-zero.`);
      }
      if (!Number.isFinite(probe.maxAsymmetryVolumeMm3) || probe.maxAsymmetryVolumeMm3 < 0) {
        throw new IntentValidationError(`Mirror probe "${probe.id}" maxAsymmetryVolumeMm3 must be finite and >= 0.`);
      }
      return probe;
    }
    case 'material_at':
    case 'empty_at': {
      if (!isFiniteVec3(probe.point)) {
        throw new IntentValidationError(`Probe "${probe.id}" (${probe.kind}) requires a finite 3D point.`);
      }
      if (probe.toleranceMm !== undefined && (!Number.isFinite(probe.toleranceMm) || probe.toleranceMm < 0)) {
        throw new IntentValidationError(`Probe "${probe.id}" toleranceMm must be finite and >= 0.`);
      }
      return probe;
    }
    case 'tool_access': {
      if (!isFiniteVec3(probe.from) || !isFiniteVec3(probe.to)) {
        throw new IntentValidationError(`Tool access probe "${probe.id}" requires finite from and to points.`);
      }
      if (vec3Distance(probe.from, probe.to) <= 1e-9) {
        throw new IntentValidationError(`Tool access probe "${probe.id}" requires distinct from and to points.`);
      }
      if (!Number.isFinite(probe.diameterMm) || probe.diameterMm <= 0) {
        throw new IntentValidationError(`Tool access probe "${probe.id}" diameterMm must be finite and > 0.`);
      }
      if (!Number.isFinite(probe.maxIntrusionVolumeMm3) || probe.maxIntrusionVolumeMm3 < 0) {
        throw new IntentValidationError(`Tool access probe "${probe.id}" maxIntrusionVolumeMm3 must be finite and >= 0.`);
      }
      return probe;
    }
    default:
      throw new IntentValidationError(`Unsupported intent probe kind: "${String((probe as { kind?: unknown }).kind)}".`);
  }
}

export function suggestIntentProbes(
  features: readonly IntentFeatureDescriptor[],
  defaults?: {
    readonly maxAsymmetryVolumeMm3?: number;
    readonly maxIntrusionVolumeMm3?: number;
    readonly toleranceMm?: number;
  },
): DesignIntentProbe[] {
  const maxAsymmetryVolumeMm3 = defaults?.maxAsymmetryVolumeMm3 ?? 0.5;
  const maxIntrusionVolumeMm3 = defaults?.maxIntrusionVolumeMm3 ?? 0.1;
  const toleranceMm = defaults?.toleranceMm ?? 0.05;
  const probes: DesignIntentProbe[] = [];

  for (const feature of features) {
    const labelBase = feature.label ?? feature.id;
    const normalizedType = feature.type.trim().toLowerCase();

    if ((normalizedType === 'hole' || normalizedType === 'slot') && feature.center) {
      probes.push({
        id: `suggest:empty_at:${feature.id}`,
        kind: 'empty_at',
        label: `${labelBase} interior must stay empty`,
        point: [...feature.center] as Vec3,
        toleranceMm,
        sourceFeatureId: feature.id,
        status: 'suggested',
      });
    } else if ((normalizedType === 'rib' || normalizedType === 'boss') && feature.center) {
      probes.push({
        id: `suggest:material_at:${feature.id}`,
        kind: 'material_at',
        label: `${labelBase} core must contain material`,
        point: [...feature.center] as Vec3,
        toleranceMm,
        sourceFeatureId: feature.id,
        status: 'suggested',
      });
    }

    if (feature.mirrorPlane) {
      probes.push({
        id: `suggest:mirror:${feature.id}`,
        kind: 'mirror',
        label: `${labelBase} symmetry plane`,
        planeOrigin: [...feature.mirrorPlane.origin] as Vec3,
        planeNormal: [...feature.mirrorPlane.normal] as Vec3,
        maxAsymmetryVolumeMm3,
        sourceFeatureId: feature.id,
        status: 'suggested',
      });
    }

    if (feature.toolAccess) {
      probes.push({
        id: `suggest:tool_access:${feature.id}`,
        kind: 'tool_access',
        label: `${labelBase} tool access corridor`,
        from: [...feature.toolAccess.from] as Vec3,
        to: [...feature.toolAccess.to] as Vec3,
        diameterMm: feature.toolAccess.diameterMm,
        maxIntrusionVolumeMm3,
        includeAssemblyParts: feature.toolAccess.includeAssemblyParts ?? false,
        sourceFeatureId: feature.id,
        status: 'suggested',
      });
    }
  }

  return probes;
}

export function confirmIntentProbe(probe: DesignIntentProbe): DesignIntentProbe {
  return {
    ...validateDesignIntentProbe(probe),
    status: 'confirmed',
  };
}

function roundVolume(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

export function evaluateDesignIntents(
  probes: readonly DesignIntentProbe[],
  evaluator: IntentGeometryEvaluator,
  options?: EvaluateDesignIntentsOptions,
): IntentEvaluationSummary {
  const missingIntentPolicy: MissingIntentPolicy = options?.missingIntentPolicy ?? 'warn';
  const strict = options?.strict === true;
  const checkerVersion = options?.checkerVersion ?? 'intent-checks/1';
  const warnings: string[] = [];
  const results: IntentCheckResult[] = [];
  const dfmToolAccessChecks: DfmToolAccessLink[] = [];
  const checks: EvidenceCheckInput[] = [];
  const seenProbeIds = new Set<string>();
  const coveredFeatureSet = new Set<string>();

  let missingIntentTriggered = false;

  if (probes.length === 0) {
    missingIntentTriggered = true;
    const message = 'No design intent probes declared; geometry validity alone cannot catch shifted or asymmetric features.';
    if (missingIntentPolicy === 'fail') {
      checks.push({
        id: 'intent:missing',
        name: 'Design intent declaration presence',
        status: 'FAIL',
        gap: 'failed',
        reason: message,
      });
    } else if (missingIntentPolicy === 'warn') {
      warnings.push(message);
      checks.push({
        id: 'intent:missing',
        name: 'Design intent declaration presence',
        status: 'NOT_RUN',
        gap: 'not_attempted',
        reason: message,
      });
    } else {
      checks.push({
        id: 'intent:missing',
        name: 'Design intent declaration presence',
        status: 'SKIP',
        reason: 'Missing intents permitted by policy "allow".',
      });
    }
  }

  for (const rawProbe of probes) {
    const probe = validateDesignIntentProbe(rawProbe);
    if (seenProbeIds.has(probe.id)) {
      throw new IntentValidationError(`Duplicate intent probe id: "${probe.id}".`);
    }
    seenProbeIds.add(probe.id);
    if (probe.sourceFeatureId) {
      coveredFeatureSet.add(probe.sourceFeatureId);
    }

    const checkId = `intent:${probe.id}`;
    const checkName = probe.label ?? `${probe.kind}:${probe.id}`;

    try {
      if (probe.kind === 'material_at') {
        const observed = evaluator.classifyPoint(probe.point, probe.toleranceMm);
        const passed = observed === 'inside';
        const message = passed
          ? `Material present at [${probe.point.join(', ')}].`
          : `Expected material at [${probe.point.join(', ')}], got "${observed}".`;
        results.push({
          probeId: probe.id,
          kind: probe.kind,
          status: passed ? 'PASS' : 'FAIL',
          measuredValue: observed,
          threshold: 'inside',
          message,
          sourceFeatureId: probe.sourceFeatureId,
        });
        checks.push({
          id: checkId,
          name: checkName,
          status: passed ? 'PASS' : 'FAIL',
          observation: {
            metric: 'point_classification',
            observed,
            expected: 'inside',
            detail: message,
          },
          ...(passed ? {} : { reason: message }),
        });
      } else if (probe.kind === 'empty_at') {
        const observed = evaluator.classifyPoint(probe.point, probe.toleranceMm);
        const passed = observed === 'outside';
        const message = passed
          ? `Void verified at [${probe.point.join(', ')}].`
          : `Expected empty space at [${probe.point.join(', ')}], got "${observed}".`;
        results.push({
          probeId: probe.id,
          kind: probe.kind,
          status: passed ? 'PASS' : 'FAIL',
          measuredValue: observed,
          threshold: 'outside',
          message,
          sourceFeatureId: probe.sourceFeatureId,
        });
        checks.push({
          id: checkId,
          name: checkName,
          status: passed ? 'PASS' : 'FAIL',
          observation: {
            metric: 'point_classification',
            observed,
            expected: 'outside',
            detail: message,
          },
          ...(passed ? {} : { reason: message }),
        });
      } else if (probe.kind === 'mirror') {
        const rawVol = evaluator.measureMirrorAsymmetryVolumeMm3(probe);
        if (!Number.isFinite(rawVol) || rawVol < 0) {
          throw new IntentValidationError(`Invalid mirror asymmetry volume: ${String(rawVol)}`);
        }
        const observed = roundVolume(rawVol);
        const passed = observed <= probe.maxAsymmetryVolumeMm3;
        const message = passed
          ? `Mirror asymmetry ${observed} mm^3 within threshold ${probe.maxAsymmetryVolumeMm3} mm^3.`
          : `Mirror asymmetry ${observed} mm^3 exceeds threshold ${probe.maxAsymmetryVolumeMm3} mm^3.`;
        results.push({
          probeId: probe.id,
          kind: probe.kind,
          status: passed ? 'PASS' : 'FAIL',
          measuredValue: observed,
          threshold: probe.maxAsymmetryVolumeMm3,
          unit: 'mm3',
          message,
          sourceFeatureId: probe.sourceFeatureId,
        });
        checks.push({
          id: checkId,
          name: checkName,
          status: passed ? 'PASS' : 'FAIL',
          observation: {
            metric: 'mirror_asymmetry_volume',
            observed,
            expected: probe.maxAsymmetryVolumeMm3,
            unit: 'mm3',
            tolerance: probe.maxAsymmetryVolumeMm3,
            detail: message,
          },
          ...(passed ? {} : { reason: message }),
        });
      } else {
        const rawVol = evaluator.measureToolAccessIntrusionVolumeMm3(probe);
        if (!Number.isFinite(rawVol) || rawVol < 0) {
          throw new IntentValidationError(`Invalid tool access intrusion volume: ${String(rawVol)}`);
        }
        const observed = roundVolume(rawVol);
        const passed = observed <= probe.maxIntrusionVolumeMm3;
        const message = passed
          ? `Tool access intrusion ${observed} mm^3 within threshold ${probe.maxIntrusionVolumeMm3} mm^3.`
          : `Tool access corridor blocked: intrusion ${observed} mm^3 exceeds threshold ${probe.maxIntrusionVolumeMm3} mm^3.`;
        results.push({
          probeId: probe.id,
          kind: probe.kind,
          status: passed ? 'PASS' : 'FAIL',
          measuredValue: observed,
          threshold: probe.maxIntrusionVolumeMm3,
          unit: 'mm3',
          message,
          sourceFeatureId: probe.sourceFeatureId,
        });
        dfmToolAccessChecks.push({
          probeId: probe.id,
          sourceFeatureId: probe.sourceFeatureId,
          diameterMm: probe.diameterMm,
          intrusionVolumeMm3: observed,
          maxIntrusionVolumeMm3: probe.maxIntrusionVolumeMm3,
          includeAssemblyParts: probe.includeAssemblyParts === true,
          accessible: passed,
        });
        checks.push({
          id: checkId,
          name: checkName,
          status: passed ? 'PASS' : 'FAIL',
          observation: {
            metric: 'tool_access_intrusion_volume',
            observed,
            expected: probe.maxIntrusionVolumeMm3,
            unit: 'mm3',
            tolerance: probe.maxIntrusionVolumeMm3,
            detail: message,
          },
          ...(passed ? {} : { reason: message }),
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      results.push({
        probeId: probe.id,
        kind: probe.kind,
        status: 'ERROR',
        measuredValue: null,
        message,
        sourceFeatureId: probe.sourceFeatureId,
      });
      if (probe.kind === 'tool_access') {
        dfmToolAccessChecks.push({
          probeId: probe.id,
          sourceFeatureId: probe.sourceFeatureId,
          diameterMm: probe.diameterMm,
          intrusionVolumeMm3: null,
          maxIntrusionVolumeMm3: probe.maxIntrusionVolumeMm3,
          includeAssemblyParts: probe.includeAssemblyParts === true,
          accessible: false,
        });
      }
      checks.push({
        id: checkId,
        name: checkName,
        status: 'ERROR',
        gap: 'cannot_measure',
        reason: message,
      });
    }
  }

  const featureIds = options?.featureIds ?? [];
  const uniqueFeatures = [...new Set(featureIds)];
  const uncoveredFeatureIds = uniqueFeatures.filter((id) => !coveredFeatureSet.has(id));
  const coveredFeatures = uniqueFeatures.length - uncoveredFeatureIds.length;
  const probeCoverage: IntentProbeCoverage = {
    totalFeatures: uniqueFeatures.length,
    coveredFeatures,
    uncoveredFeatureIds,
    coverageRate: uniqueFeatures.length > 0 ? Math.round((coveredFeatures / uniqueFeatures.length) * 1e6) / 1e6 : 1,
  };

  const evidence = buildEvidenceReport({
    checkerVersion,
    surface: 'cli',
    strict,
    checks,
    inputs: {
      docRevision: options?.docRevision,
      docCanonical: options?.docCanonical,
      specCanonical: options?.specCanonical,
      extra: {
        missingIntentPolicy,
        probeCount: probes.length,
      },
    },
  });

  return {
    passed: evidence.gate.passed,
    missingIntentPolicy,
    missingIntentTriggered,
    warnings,
    results,
    dfmToolAccessChecks,
    probeCoverage,
    evidence,
  };
}
