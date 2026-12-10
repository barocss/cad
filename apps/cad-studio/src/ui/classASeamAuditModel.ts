import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';
import {
  auditBrepSeamContinuity,
  type BrepSeamContinuityAudit,
  type ContinuityGrade,
  type SeamContinuityReport,
} from '@barocss/cad-cae/geometry-cam';

export interface SeamGradeSummary {
  readonly grade: ContinuityGrade;
  readonly label: string;
  readonly count: number;
}

export interface StudioSeamAuditRow {
  readonly id: string;
  readonly label: string;
  readonly grade: ContinuityGrade;
  readonly maxG0GapMM: number;
  readonly maxG1AngleDeg: number;
  readonly maxG2CurvatureJump: number;
}

export interface StudioSeamAuditReport {
  readonly audit: BrepSeamContinuityAudit;
  readonly grades: readonly SeamGradeSummary[];
  readonly smoothRatioPct: number;
  readonly topSeams: readonly StudioSeamAuditRow[];
}

export const SEAM_GRADE_ORDER: readonly ContinuityGrade[] = ['G3', 'G2', 'G1', 'G0', 'broken'] as const;

const SEAM_GRADE_LABELS: Readonly<Record<ContinuityGrade, string>> = {
  G3: 'G3 Curvature-Rate',
  G2: 'G2 Curvature',
  G1: 'G1 Tangent',
  G0: 'G0 Sharp / Positional',
  broken: 'Broken Gap',
};

const GRADE_SEVERITY: Readonly<Record<ContinuityGrade, number>> = {
  broken: 0,
  G0: 1,
  G1: 2,
  G2: 3,
  G3: 4,
};

function friendlySeamLabel(rep: SeamContinuityReport, index: number): string {
  const raw = rep.edgeName?.trim();
  if (raw) {
    const cleaned = raw.replace(/#\d+/g, '');
    if (cleaned.length > 0 && cleaned.length <= 28) return cleaned;
  }
  return `Seam ${index + 1}`;
}

/** Run live Class-A surface seam continuity audit (G0/G1/G2/G3) on the active StudioDoc solid B-rep. */
export function evaluateStudioClassASeamAudit(
  doc: StudioDoc,
  sampleCount = 9,
): StudioSeamAuditReport | null {
  try {
    const snap = snapshotOf(doc);
    const brep = snap.outputs.find((o) => o.brep)?.brep;
    if (!brep) return null;

    const audit = auditBrepSeamContinuity(brep, { sampleCount });
    const grades: SeamGradeSummary[] = SEAM_GRADE_ORDER.map((grade) => ({
      grade,
      label: SEAM_GRADE_LABELS[grade],
      count: audit.countsByGrade[grade] ?? 0,
    }));

    const smoothCount =
      (audit.countsByGrade.G1 ?? 0) +
      (audit.countsByGrade.G2 ?? 0) +
      (audit.countsByGrade.G3 ?? 0);
    const smoothRatioPct = audit.totalSeams > 0 ? (smoothCount / audit.totalSeams) * 100 : 100;

    const sorted = [...audit.seams].sort((a, b) => {
      const sev = GRADE_SEVERITY[a.grade] - GRADE_SEVERITY[b.grade];
      if (sev !== 0) return sev;
      return b.maxG1AngleDeg - a.maxG1AngleDeg;
    });

    const topSeams: StudioSeamAuditRow[] = sorted.slice(0, 6).map((s, idx) => ({
      id: s.edgeId,
      label: friendlySeamLabel(s, idx),
      grade: s.grade,
      maxG0GapMM: s.maxG0GapMM,
      maxG1AngleDeg: s.maxG1AngleDeg,
      maxG2CurvatureJump: s.maxG2CurvatureJump,
    }));

    return { audit, grades, smoothRatioPct, topSeams };
  } catch {
    return null;
  }
}
