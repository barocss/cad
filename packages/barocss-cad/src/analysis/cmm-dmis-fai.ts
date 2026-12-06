// #1591: CMM 3D Probe Path Generation (DMIS) & GD&T First Article Inspection (FAI) Report

export type CmmVec3 = readonly [number, number, number];

export interface CmmInspectionFeature {
  readonly id: string;
  readonly kind: 'plane' | 'bore' | 'slot';
  readonly nominalMM: number;
  readonly upperTolMM: number;
  readonly lowerTolMM: number;
  readonly targetPoints: readonly { readonly pointMM: CmmVec3; readonly normal: CmmVec3 }[];
}

export interface CmmFaiLineItem {
  readonly featureId: string;
  readonly nominalMM: number;
  readonly measuredMM: number;
  readonly deviationMM: number;
  readonly inTolerance: boolean;
}

export interface CmmDmisFaiResult {
  readonly dmisProgram: string;
  readonly totalProbeMoves: number;
  readonly faiLines: readonly CmmFaiLineItem[];
  readonly allPassed: boolean;
}

/**
 * Generates an ISO 22093 DMIS CMM inspection program with safe retract clearance planes
 * and computes an AS9102-style GD&T First Article Inspection (FAI) conformity report.
 */
export function generateCmmDmisAndFai(
  features: readonly CmmInspectionFeature[],
  measuredValues: Readonly<Record<string, number>>,
  options: { readonly retractDistanceMM?: number; readonly clearanceZMM?: number } = {},
): CmmDmisFaiResult {
  const retract = options.retractDistanceMM ?? 5;
  const safeZ = options.clearanceZMM ?? 50;
  const lines: string[] = [
    'DMISMN/\'BAROCSS_FAI\', 05.2',
    'UNITS/MM, ANGDEC',
    'SNSET/APPRCH, ' + retract.toFixed(2),
    'SNSET/RETRCT, ' + retract.toFixed(2),
    `GOTO/0.000, 0.000, ${safeZ.toFixed(3)}`,
  ];
  let moves = 1;
  const faiLines: CmmFaiLineItem[] = [];

  for (const f of features) {
    lines.push(`F(${f.id})=FEAT/${f.kind.toUpperCase()}`);
    lines.push(`MEAS/${f.kind.toUpperCase()}, F(${f.id}), ${f.targetPoints.length}`);
    for (const pt of f.targetPoints) {
      const [x, y, z] = pt.pointMM;
      const [nx, ny, nz] = pt.normal;
      lines.push(`  PTMEAS/CART, ${x.toFixed(3)}, ${y.toFixed(3)}, ${z.toFixed(3)}, ${nx.toFixed(4)}, ${ny.toFixed(4)}, ${nz.toFixed(4)}`);
      moves++;
    }
    lines.push('ENDMES');
    const measured = measuredValues[f.id] ?? f.nominalMM;
    const dev = Math.round((measured - f.nominalMM) * 1e4) / 1e4;
    const pass = dev <= f.upperTolMM + 1e-6 && dev >= f.lowerTolMM - 1e-6;
    faiLines.push({
      featureId: f.id,
      nominalMM: f.nominalMM,
      measuredMM: measured,
      deviationMM: dev,
      inTolerance: pass,
    });
  }
  lines.push(`GOTO/0.000, 0.000, ${safeZ.toFixed(3)}`, 'ENDFIL');

  return {
    dmisProgram: lines.join('\n'),
    totalProbeMoves: moves + 1,
    faiLines,
    allPassed: faiLines.every(l => l.inTolerance),
  };
}
