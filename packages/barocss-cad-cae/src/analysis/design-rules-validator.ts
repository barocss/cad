// Deterministic design-rules validator for assemblability, constraint completeness,
// over-constraint, tolerance worst-case interference, and fastener accessibility (#4841).
// Pure TypeScript with zero runtime imports.

export type DesignRuleId =
  | 'assembly_sequence'
  | 'interlock'
  | 'constraint_completeness'
  | 'over_constraint'
  | 'tolerance_interference'
  | 'fastener_accessibility';

export type DesignRuleStatus = 'PASS' | 'FAIL' | 'UNKNOWN';

export interface AssemblySequenceEvidence {
  readonly hasOrder: boolean;
  readonly blockedPartIds?: readonly string[];
}

export interface InterlockEvidence {
  readonly interlockedPairs: readonly (readonly [string, string])[];
}

export interface ConstraintPartEvidence {
  readonly partId: string;
  readonly remainingDof: number;
  readonly axialRetained: boolean;
  readonly redundantConstraints?: number;
}

export interface ToleranceStackEvidence {
  readonly pair: readonly [string, string];
  readonly nominalClearanceMm: number;
  readonly worstCaseStackMm: number;
}

export interface FastenerAccessEvidence {
  readonly fastenerId: string;
  readonly accessible: boolean;
  readonly blockerPartId?: string;
}

export interface DesignRulesInput {
  readonly assemblySequence?: AssemblySequenceEvidence;
  readonly interlock?: InterlockEvidence;
  readonly constraints?: readonly ConstraintPartEvidence[];
  readonly tolerances?: readonly ToleranceStackEvidence[];
  readonly fasteners?: readonly FastenerAccessEvidence[];
}

export interface DesignRuleCheckResult {
  readonly ruleId: DesignRuleId;
  readonly status: DesignRuleStatus;
  readonly summary: string;
  readonly remediation: string | null;
  readonly details: readonly string[];
}

export interface DesignRulesReport {
  readonly overallStatus: DesignRuleStatus;
  readonly passCount: number;
  readonly failCount: number;
  readonly unknownCount: number;
  readonly checks: readonly DesignRuleCheckResult[];
}

function checkAssemblySequence(ev?: AssemblySequenceEvidence): DesignRuleCheckResult {
  if (!ev) {
    return {
      ruleId: 'assembly_sequence',
      status: 'UNKNOWN',
      summary: 'No disassembly/assembly sequence evidence provided.',
      remediation: 'Run exploded-disassembly planning before claiming readiness.',
      details: [],
    };
  }
  if (ev.hasOrder) {
    return {
      ruleId: 'assembly_sequence',
      status: 'PASS',
      summary: 'Collision-free assembly/disassembly sequence exists.',
      remediation: null,
      details: [],
    };
  }
  const blocked = ev.blockedPartIds ?? [];
  return {
    ruleId: 'assembly_sequence',
    status: 'FAIL',
    summary: 'No collision-free assembly/disassembly sequence found.',
    remediation: 'Adjust part clearances or split blocking features so every part has an extraction path.',
    details: blocked.map((id) => `blocked:${id}`),
  };
}

function checkInterlock(ev?: InterlockEvidence): DesignRuleCheckResult {
  if (!ev) {
    return {
      ruleId: 'interlock',
      status: 'UNKNOWN',
      summary: 'No interlock evidence provided.',
      remediation: 'Run directional blocking graph analysis to verify zero mutual interlocks.',
      details: [],
    };
  }
  if (ev.interlockedPairs.length === 0) {
    return {
      ruleId: 'interlock',
      status: 'PASS',
      summary: 'No mutually interlocked part pairs detected.',
      remediation: null,
      details: [],
    };
  }
  return {
    ruleId: 'interlock',
    status: 'FAIL',
    summary: `Detected ${ev.interlockedPairs.length} interlocked part pair(s).`,
    remediation: 'Remove mutual geometry traps or redesign housing split lines for sequential insertion.',
    details: ev.interlockedPairs.map(([a, b]) => `interlock:${a}<->${b}`),
  };
}

function checkConstraintCompleteness(
  constraints?: readonly ConstraintPartEvidence[],
): DesignRuleCheckResult {
  if (!constraints) {
    return {
      ruleId: 'constraint_completeness',
      status: 'UNKNOWN',
      summary: 'No per-part constraint/DOF evidence provided.',
      remediation: 'Evaluate assembly DOF and axial retention for every non-grounded part.',
      details: [],
    };
  }
  const issues: string[] = [];
  for (const c of constraints) {
    if (!Number.isFinite(c.remainingDof) || c.remainingDof < 0) {
      throw new RangeError(`remainingDof for ${c.partId} must be a non-negative finite number`);
    }
    if (c.remainingDof > 0) {
      issues.push(`underconstrained:${c.partId}(dof=${c.remainingDof})`);
    }
    if (!c.axialRetained) {
      issues.push(`unretained_axial:${c.partId}`);
    }
  }
  if (issues.length === 0) {
    return {
      ruleId: 'constraint_completeness',
      status: 'PASS',
      summary: 'All evaluated parts are fully constrained with axial retention.',
      remediation: null,
      details: [],
    };
  }
  return {
    ruleId: 'constraint_completeness',
    status: 'FAIL',
    summary: `Found ${issues.length} constraint completeness issue(s).`,
    remediation: 'Add locating mates or retaining features (shoulders, circlips, fasteners) to eliminate free DOF.',
    details: issues,
  };
}

function checkOverConstraint(
  constraints?: readonly ConstraintPartEvidence[],
): DesignRuleCheckResult {
  if (!constraints) {
    return {
      ruleId: 'over_constraint',
      status: 'UNKNOWN',
      summary: 'No redundant-constraint evidence provided.',
      remediation: 'Run mate solver redundancy diagnostics before sign-off.',
      details: [],
    };
  }
  const issues: string[] = [];
  for (const c of constraints) {
    const redundant = c.redundantConstraints ?? 0;
    if (!Number.isInteger(redundant) || redundant < 0) {
      throw new RangeError(`redundantConstraints for ${c.partId} must be a non-negative integer`);
    }
    if (redundant > 0) {
      issues.push(`redundant:${c.partId}(count=${redundant})`);
    }
  }
  if (issues.length === 0) {
    return {
      ruleId: 'over_constraint',
      status: 'PASS',
      summary: 'Zero over-constrained or redundant mates detected.',
      remediation: null,
      details: [],
    };
  }
  return {
    ruleId: 'over_constraint',
    status: 'FAIL',
    summary: `Detected redundant constraints on ${issues.length} part(s).`,
    remediation: 'Remove duplicate locating mates or replace rigid mates with kinematic equivalents.',
    details: issues,
  };
}

function checkToleranceInterference(
  tolerances?: readonly ToleranceStackEvidence[],
): DesignRuleCheckResult {
  if (!tolerances) {
    return {
      ruleId: 'tolerance_interference',
      status: 'UNKNOWN',
      summary: 'No tolerance stackup evidence provided.',
      remediation: 'Provide worst-case tolerance stackup pairs against nominal clearance.',
      details: [],
    };
  }
  const issues: string[] = [];
  for (const t of tolerances) {
    if (!Number.isFinite(t.nominalClearanceMm) || !Number.isFinite(t.worstCaseStackMm) || t.worstCaseStackMm < 0) {
      throw new RangeError(`invalid tolerance evidence for ${t.pair[0]}<->${t.pair[1]}`);
    }
    const minClearance = t.nominalClearanceMm - t.worstCaseStackMm;
    if (minClearance < 0) {
      issues.push(`interference:${t.pair[0]}<->${t.pair[1]}(min=${minClearance.toFixed(4)}mm)`);
    }
  }
  if (issues.length === 0) {
    return {
      ruleId: 'tolerance_interference',
      status: 'PASS',
      summary: 'All evaluated tolerance pairs maintain non-negative worst-case clearance.',
      remediation: null,
      details: [],
    };
  }
  return {
    ruleId: 'tolerance_interference',
    status: 'FAIL',
    summary: `Detected ${issues.length} worst-case tolerance interference(s).`,
    remediation: 'Increase nominal clearance or tighten critical feature tolerances to eliminate negative stackup.',
    details: issues,
  };
}

function checkFastenerAccessibility(
  fasteners?: readonly FastenerAccessEvidence[],
): DesignRuleCheckResult {
  if (!fasteners) {
    return {
      ruleId: 'fastener_accessibility',
      status: 'UNKNOWN',
      summary: 'No fastener tool-access evidence provided.',
      remediation: 'Verify driver/wrench clearance cones for every fastener.',
      details: [],
    };
  }
  const issues: string[] = [];
  for (const f of fasteners) {
    if (!f.accessible) {
      issues.push(
        f.blockerPartId
          ? `blocked_fastener:${f.fastenerId}(by=${f.blockerPartId})`
          : `blocked_fastener:${f.fastenerId}`,
      );
    }
  }
  if (issues.length === 0) {
    return {
      ruleId: 'fastener_accessibility',
      status: 'PASS',
      summary: 'All fasteners have clear tool access.',
      remediation: null,
      details: [],
    };
  }
  return {
    ruleId: 'fastener_accessibility',
    status: 'FAIL',
    summary: `${issues.length} fastener(s) lack tool access.`,
    remediation: 'Add access holes, relocate obstructing flanges, or reorder assembly steps.',
    details: issues,
  };
}

/**
 * Validates assembly design rules deterministically from precomputed evidence,
 * reporting PASS / FAIL / UNKNOWN per rule with actionable remediation hints.
 */
export function validateDesignRules(input: DesignRulesInput): DesignRulesReport {
  if (!input || typeof input !== 'object') {
    throw new RangeError('design rules input must be an object');
  }

  const checks: DesignRuleCheckResult[] = [
    checkAssemblySequence(input.assemblySequence),
    checkInterlock(input.interlock),
    checkConstraintCompleteness(input.constraints),
    checkOverConstraint(input.constraints),
    checkToleranceInterference(input.tolerances),
    checkFastenerAccessibility(input.fasteners),
  ];

  let passCount = 0;
  let failCount = 0;
  let unknownCount = 0;
  for (const c of checks) {
    if (c.status === 'PASS') passCount += 1;
    else if (c.status === 'FAIL') failCount += 1;
    else unknownCount += 1;
  }

  const overallStatus: DesignRuleStatus =
    failCount > 0 ? 'FAIL' : unknownCount > 0 ? 'UNKNOWN' : 'PASS';

  return {
    overallStatus,
    passCount,
    failCount,
    unknownCount,
    checks,
  };
}
