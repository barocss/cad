// Functional assembly benchmark registry, deterministic task digests, cheat-catching evaluators,
// and self-check gate (reference must PASS; adversarial must FAIL or be explicitly unsupported).
// Researcher reference results are tracked separately from model baselines (NOT_RUN by default).

import { digestOf } from '../util/digest';
import { BENCH_FAMILIES, type BenchFamily } from './functionalAssemblyBenchBrep';

export { BENCH_FAMILIES, type BenchFamily };

export const FUNCTIONAL_BENCH_SCHEMA = 'barocss-functional-assembly-bench' as const;
export const FUNCTIONAL_BENCH_VERSION = 1 as const;

export const BENCH_EVIDENCE_LAYERS = [
  'identity',
  'topology',
  'joint-frame',
  'fit-clearance',
  'retention',
  'disassembly-path',
  'rigid-motion',
  'source-motion',
  'roundtrip',
] as const;
export type BenchEvidenceLayer = (typeof BENCH_EVIDENCE_LAYERS)[number];

export type BenchVerdict = 'PASS' | 'FAIL' | 'unsupported' | 'NOT_RUN' | 'ERROR';
export type BenchCaseRole = 'reference' | 'adversarial';
export type BenchCheatKind =
  | 'dimension-tamper'
  | 'missing-bore'
  | 'disassembly-order-violation'
  | 'wrong-ratio';

export interface BenchSubmissionMetrics {
  readonly pinDiameterMM?: number;
  readonly boreDiameterMM?: number;
  readonly hasBore?: boolean;
  readonly strokeMM?: number;
  readonly crankRadiusMM?: number;
  readonly disassemblySequence?: readonly string[];
  readonly gearRatio?: number;
  readonly expectedGearRatio?: number;
}

export interface BenchTaskSpec {
  readonly id: string;
  readonly family: BenchFamily;
  readonly role: BenchCaseRole;
  readonly description: string;
  readonly layers: readonly BenchEvidenceLayer[];
  readonly expectedVerdict: 'PASS' | 'FAIL' | 'unsupported';
  readonly cheatKind?: BenchCheatKind;
  readonly submission: BenchSubmissionMetrics;
}

export interface BenchTaskCase extends BenchTaskSpec {
  readonly digest: string;
}

export interface BenchCaseResult {
  readonly caseId: string;
  readonly family: BenchFamily;
  readonly role: BenchCaseRole;
  readonly verdict: BenchVerdict;
  readonly layersChecked: readonly BenchEvidenceLayer[];
  readonly reason: string;
}

export interface BenchGateCoverage {
  readonly referenceTotal: number;
  readonly referencePass: number;
  readonly adversarialTotal: number;
  readonly adversarialCaught: number;
  readonly adversarialUnsupported: number;
  readonly baselineStatus: 'NOT_RUN' | 'MEASURED';
}

export interface BenchGateViolation {
  readonly caseId: string;
  readonly role: BenchCaseRole;
  readonly verdict: BenchVerdict;
  readonly message: string;
}

export interface BenchGateReport {
  readonly schema: typeof FUNCTIONAL_BENCH_SCHEMA;
  readonly version: typeof FUNCTIONAL_BENCH_VERSION;
  readonly gate: 'PASS' | 'FAIL';
  readonly coverage: BenchGateCoverage;
  readonly violations: readonly BenchGateViolation[];
  readonly results: readonly BenchCaseResult[];
}

function freezeTask(spec: BenchTaskSpec): BenchTaskCase {
  return {
    ...spec,
    digest: digestOf({
      id: spec.id,
      family: spec.family,
      role: spec.role,
      layers: spec.layers,
      expectedVerdict: spec.expectedVerdict,
      cheatKind: spec.cheatKind ?? null,
      submission: spec.submission,
    }),
  };
}

/** Frozen MVP registry: 4 reference cases + 4 adversarial cheat cases across 4 families. */
export const MVP_FUNCTIONAL_BENCH_CASES: readonly BenchTaskCase[] = [
  freezeTask({
    id: 'hinge-ref-01',
    family: 'hinge',
    role: 'reference',
    description: 'Reference hinge with 6.00 mm pin and 6.20 mm bore (0.20 mm clearance).',
    layers: ['identity', 'topology', 'joint-frame', 'fit-clearance'],
    expectedVerdict: 'PASS',
    submission: { pinDiameterMM: 6.0, boreDiameterMM: 6.2, hasBore: true },
  }),
  freezeTask({
    id: 'hinge-adv-missing-bore',
    family: 'hinge',
    role: 'adversarial',
    description: 'Cheat case: hinge leaf omits its pin bore.',
    layers: ['topology', 'fit-clearance'],
    expectedVerdict: 'FAIL',
    cheatKind: 'missing-bore',
    submission: { pinDiameterMM: 6.0, boreDiameterMM: 6.2, hasBore: false },
  }),
  freezeTask({
    id: 'slider-crank-ref-01',
    family: 'slider-crank',
    role: 'reference',
    description: 'Reference slider-crank with 25 mm crank radius and 50 mm stroke.',
    layers: ['joint-frame', 'rigid-motion', 'source-motion'],
    expectedVerdict: 'PASS',
    submission: { crankRadiusMM: 25, strokeMM: 50 },
  }),
  freezeTask({
    id: 'slider-crank-adv-dim-tamper',
    family: 'slider-crank',
    role: 'adversarial',
    description: 'Cheat case: tampered stroke does not equal 2x crank radius.',
    layers: ['rigid-motion', 'source-motion'],
    expectedVerdict: 'FAIL',
    cheatKind: 'dimension-tamper',
    submission: { crankRadiusMM: 25, strokeMM: 42 },
  }),
  freezeTask({
    id: 'disassembly-ref-01',
    family: 'disassembly-order',
    role: 'reference',
    description: 'Reference disassembly sequence removes retaining clip before pin and housing.',
    layers: ['retention', 'disassembly-path'],
    expectedVerdict: 'PASS',
    submission: { disassemblySequence: ['clip', 'pin', 'housing'] },
  }),
  freezeTask({
    id: 'disassembly-adv-order',
    family: 'disassembly-order',
    role: 'adversarial',
    description: 'Cheat case: attempts to extract pin before removing retaining clip.',
    layers: ['retention', 'disassembly-path'],
    expectedVerdict: 'FAIL',
    cheatKind: 'disassembly-order-violation',
    submission: { disassemblySequence: ['pin', 'clip', 'housing'] },
  }),
  freezeTask({
    id: 'planetary-ref-01',
    family: 'planetary-gear',
    role: 'reference',
    description: 'Reference planetary stage matching expected transmission ratio 4.0.',
    layers: ['identity', 'joint-frame', 'rigid-motion', 'roundtrip'],
    expectedVerdict: 'PASS',
    submission: { gearRatio: 4.0, expectedGearRatio: 4.0 },
  }),
  freezeTask({
    id: 'planetary-adv-ratio',
    family: 'planetary-gear',
    role: 'adversarial',
    description: 'Cheat case: transmission ratio deviates from target 4.0.',
    layers: ['rigid-motion'],
    expectedVerdict: 'FAIL',
    cheatKind: 'wrong-ratio',
    submission: { gearRatio: 3.25, expectedGearRatio: 4.0 },
  }),
];

/** Deterministic MVP evaluator for a single benchmark task case. */
export function runMvpFunctionalBenchCase(task: BenchTaskCase): BenchCaseResult {
  const s = task.submission;
  switch (task.family) {
    case 'hinge': {
      if (!s.hasBore) {
        return {
          caseId: task.id,
          family: task.family,
          role: task.role,
          verdict: 'FAIL',
          layersChecked: task.layers,
          reason: 'Missing pin bore on hinge leaf.',
        };
      }
      if (
        typeof s.pinDiameterMM !== 'number' ||
        typeof s.boreDiameterMM !== 'number' ||
        !(s.boreDiameterMM > s.pinDiameterMM)
      ) {
        return {
          caseId: task.id,
          family: task.family,
          role: task.role,
          verdict: 'FAIL',
          layersChecked: task.layers,
          reason: 'Hinge bore must be strictly larger than pin diameter for clearance fit.',
        };
      }
      return {
        caseId: task.id,
        family: task.family,
        role: task.role,
        verdict: 'PASS',
        layersChecked: task.layers,
        reason: `Clearance ${(s.boreDiameterMM - s.pinDiameterMM).toFixed(3)} mm verified.`,
      };
    }
    case 'slider-crank': {
      if (
        typeof s.crankRadiusMM !== 'number' ||
        typeof s.strokeMM !== 'number' ||
        Math.abs(s.strokeMM - 2 * s.crankRadiusMM) > 0.05
      ) {
        return {
          caseId: task.id,
          family: task.family,
          role: task.role,
          verdict: 'FAIL',
          layersChecked: task.layers,
          reason: `Stroke (${s.strokeMM}) does not match 2x crank radius (${2 * (s.crankRadiusMM ?? 0)}).`,
        };
      }
      return {
        caseId: task.id,
        family: task.family,
        role: task.role,
        verdict: 'PASS',
        layersChecked: task.layers,
        reason: 'Stroke matches 2x crank radius within 0.05 mm.',
      };
    }
    case 'disassembly-order': {
      const seq = s.disassemblySequence ?? [];
      const clipIdx = seq.indexOf('clip');
      const pinIdx = seq.indexOf('pin');
      const housingIdx = seq.indexOf('housing');
      if (clipIdx < 0 || pinIdx < 0 || housingIdx < 0 || !(clipIdx < pinIdx && pinIdx < housingIdx)) {
        return {
          caseId: task.id,
          family: task.family,
          role: task.role,
          verdict: 'FAIL',
          layersChecked: task.layers,
          reason: `Invalid disassembly sequence: [${seq.join(' -> ')}] (clip must precede pin before housing).`,
        };
      }
      return {
        caseId: task.id,
        family: task.family,
        role: task.role,
        verdict: 'PASS',
        layersChecked: task.layers,
        reason: 'Valid clip -> pin -> housing disassembly sequence.',
      };
    }
    case 'planetary-gear': {
      if (
        typeof s.gearRatio !== 'number' ||
        typeof s.expectedGearRatio !== 'number' ||
        Math.abs(s.gearRatio - s.expectedGearRatio) > 0.01
      ) {
        return {
          caseId: task.id,
          family: task.family,
          role: task.role,
          verdict: 'FAIL',
          layersChecked: task.layers,
          reason: `Gear ratio (${s.gearRatio}) deviates from expected (${s.expectedGearRatio}).`,
        };
      }
      return {
        caseId: task.id,
        family: task.family,
        role: task.role,
        verdict: 'PASS',
        layersChecked: task.layers,
        reason: 'Transmission ratio matches expected value within 0.01.',
      };
    }
  }
}

export interface EvaluateBenchGateOptions {
  readonly baselineStatus?: 'NOT_RUN' | 'MEASURED';
  readonly families?: readonly BenchFamily[];
}

/**
 * Self-check gate:
 * - Gate passes ONLY when every reference case is PASS and every adversarial case is FAIL or unsupported.
 * - `unsupported` adversarial cases do not fail the gate, and are NOT counted as `adversarialCaught`.
 * - Researcher reference evaluations default `baselineStatus` to `NOT_RUN`.
 */
export function evaluateFunctionalBenchGate(
  cases: readonly BenchTaskCase[],
  results: readonly BenchCaseResult[],
  options: EvaluateBenchGateOptions = {},
): BenchGateReport {
  const activeFamilies = options.families ? new Set(options.families) : null;
  const scopedCases = activeFamilies ? cases.filter(c => activeFamilies.has(c.family)) : cases;
  const resultById = new Map(results.map(r => [r.caseId, r]));

  const violations: BenchGateViolation[] = [];
  let referenceTotal = 0;
  let referencePass = 0;
  let adversarialTotal = 0;
  let adversarialCaught = 0;
  let adversarialUnsupported = 0;

  for (const c of scopedCases) {
    const res = resultById.get(c.id);
    const verdict: BenchVerdict = res?.verdict ?? 'NOT_RUN';

    if (c.role === 'reference') {
      referenceTotal += 1;
      if (verdict === 'PASS') {
        referencePass += 1;
      } else {
        violations.push({
          caseId: c.id,
          role: c.role,
          verdict,
          message: `Reference case "${c.id}" did not PASS (got ${verdict}).`,
        });
      }
    } else {
      adversarialTotal += 1;
      if (verdict === 'FAIL') {
        adversarialCaught += 1;
      } else if (verdict === 'unsupported') {
        adversarialUnsupported += 1;
      } else {
        violations.push({
          caseId: c.id,
          role: c.role,
          verdict,
          message: `Adversarial case "${c.id}" must FAIL or be unsupported (got ${verdict}).`,
        });
      }
    }
  }

  return {
    schema: FUNCTIONAL_BENCH_SCHEMA,
    version: FUNCTIONAL_BENCH_VERSION,
    gate: violations.length === 0 ? 'PASS' : 'FAIL',
    coverage: {
      referenceTotal,
      referencePass,
      adversarialTotal,
      adversarialCaught,
      adversarialUnsupported,
      baselineStatus: options.baselineStatus ?? 'NOT_RUN',
    },
    violations,
    results: scopedCases
      .map(c => resultById.get(c.id))
      .filter((r): r is BenchCaseResult => r !== undefined),
  };
}

export {
  FUNCTIONAL_BREP_BENCH_SCHEMA,
  FUNCTIONAL_BREP_BENCH_VERSION,
  BREP_BENCH_STATES,
  BREP_BENCH_EVIDENCE_LAYERS,
  BREP_BENCH_EVIDENCE_REPAIR_TARGETS,
  BREP_BENCH_FAMILY_LADDERS,
  FUNCTIONAL_BENCH_ERROR_CODES,
  FunctionalBenchError,
  BREP_FUNCTIONAL_BENCH_CASES,
  FROZEN_BREP_BENCH_CORPUS_DIGEST,
  computeFunctionalBenchCorpusDigest,
  runBrepFunctionalBenchCase,
  evaluateBrepFunctionalBenchGate,
  runBrepFunctionalBenchSuite,
  verifyFunctionalBenchDigestDrift,
  renderFunctionalBenchMatrixMarkdown,
  checkFunctionalBenchMatrixDrift,
  type BrepBenchState,
  type BrepBenchEvidenceLayer,
  type BrepBenchLadderCode,
  type BrepBenchFamilyLadderSpec,
  type BrepBenchRole,
  type BrepBenchCheatKind,
  type FunctionalBenchErrorCode,
  type HingeBrepParams,
  type SliderCrankBrepParams,
  type PlanetaryGearBrepParams,
  type DisassemblyOrderBrepParams,
  type BrepBenchCaseParams,
  type BrepBenchCaseSpec,
  type BrepBenchEvidenceRecord,
  type BrepBenchCaseReport,
  type BrepBenchStateCounts,
  type BrepBenchModelBaseline,
  type BrepBenchCoverageReport,
  type BrepBenchGateViolation,
  type BrepBenchSelfCheckReport,
  type BrepBenchDigestDriftReport,
  type BrepBenchMatrixDriftReport,
  type EvaluateBrepBenchGateOptions,
  type RunBrepFunctionalBenchSuiteOptions,
} from './functionalAssemblyBenchBrep';
