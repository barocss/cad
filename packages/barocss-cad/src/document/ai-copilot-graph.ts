// #1567: AI Parametric CAD Copilot — Intent/Prompt -> Constraint Feature Graph & Auto-DFM Repair Loop

export interface CopilotParameter {
  readonly name: string;
  readonly valueMM: number;
  readonly minMM?: number;
  readonly maxMM?: number;
  readonly expression?: string;
}

export interface CopilotFeatureNode {
  readonly id: string;
  readonly kind: 'sketch' | 'extrude' | 'shell' | 'hole-pattern' | 'fillet' | 'draft';
  readonly dependsOn: readonly string[];
  readonly params: Readonly<Record<string, number | string | boolean>>;
}

export interface CopilotFeatureGraph {
  readonly intent: string;
  readonly process: 'fdm' | 'cnc' | 'injection' | 'sheet';
  readonly material: string;
  readonly parameters: readonly CopilotParameter[];
  readonly features: readonly CopilotFeatureNode[];
}

export interface CopilotDfmViolation {
  readonly featureId: string;
  readonly rule: 'min-wall' | 'min-hole-diameter' | 'min-fillet-radius' | 'min-draft-deg';
  readonly measured: number;
  readonly limit: number;
  readonly message: string;
}

export interface CopilotRepairReport {
  readonly repairedGraph: CopilotFeatureGraph;
  readonly violationsBefore: readonly CopilotDfmViolation[];
  readonly violationsAfter: readonly CopilotDfmViolation[];
  readonly appliedFixes: readonly string[];
  readonly fullyResolved: boolean;
}

const PROCESS_LIMITS: Record<CopilotFeatureGraph['process'], { minWall: number; minHoleDia: number; minFillet: number; minDraft: number }> = {
  fdm: { minWall: 1.2, minHoleDia: 2.0, minFillet: 0.5, minDraft: 0 },
  cnc: { minWall: 0.8, minHoleDia: 1.5, minFillet: 1.0, minDraft: 0 },
  injection: { minWall: 1.2, minHoleDia: 1.5, minFillet: 0.5, minDraft: 1.5 },
  sheet: { minWall: 0.8, minHoleDia: 2.0, minFillet: 1.0, minDraft: 0 },
};

/**
 * Synthesizes a constrained parametric feature graph from a natural-language CAD intent string.
 * Extracts dimensions (`WxDxH mm`), wall thickness, hole count/diameter (e.g. `M3`, `Ø4`),
 * fillet radius, material, and manufacturing process.
 */
export function synthesizeParametricGraph(prompt: string): CopilotFeatureGraph {
  const lower = prompt.toLowerCase();
  const dimMatch = /(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*mm/i.exec(prompt);
  const width = dimMatch ? Number(dimMatch[1]) : 60;
  const depth = dimMatch ? Number(dimMatch[2]) : 40;
  const height = dimMatch ? Number(dimMatch[3]) : 20;

  const wallMatch = /(\d+(?:\.\d+)?)\s*mm\s*wall|wall\s*(?:thickness\s*)?(\d+(?:\.\d+)?)\s*mm/i.exec(prompt);
  const wall = wallMatch ? Number(wallMatch[1] ?? wallMatch[2]) : (lower.includes('enclosure') || lower.includes('box') ? 2.0 : 0);

  const holeMatch = /(\d+)\s*(?:x\s*)?(?:m(\d+(?:\.\d+)?)|[øØ](\d+(?:\.\d+)?))/i.exec(prompt);
  const holeCount = holeMatch ? Number(holeMatch[1]) : 0;
  const holeDia = holeMatch ? Number(holeMatch[2] ? Number(holeMatch[2]) + 0.2 : holeMatch[3]) : 0;

  const filletMatch = /(?:fillet|r)\s*(\d+(?:\.\d+)?)\s*mm/i.exec(prompt);
  const filletR = filletMatch ? Number(filletMatch[1]) : (lower.includes('enclosure') ? 2.0 : 0);

  const process: CopilotFeatureGraph['process'] =
    lower.includes('injection') || lower.includes('mold') ? 'injection'
      : lower.includes('cnc') || lower.includes('mill') ? 'cnc'
        : lower.includes('sheet') ? 'sheet'
          : 'fdm';

  const material = lower.includes('aluminum') || lower.includes('6061') ? 'al-6061'
    : lower.includes('abs') ? 'abs'
      : lower.includes('steel') ? 'steel-304'
        : 'pla';

  const parameters: CopilotParameter[] = [
    { name: 'W', valueMM: width, minMM: 5, maxMM: 1000 },
    { name: 'D', valueMM: depth, minMM: 5, maxMM: 1000 },
    { name: 'H', valueMM: height, minMM: 2, maxMM: 500 },
  ];
  const features: CopilotFeatureNode[] = [
    { id: 'sketch_base', kind: 'sketch', dependsOn: [], params: { profile: 'rectangle', width: 'W', depth: 'D' } },
    { id: 'extrude_main', kind: 'extrude', dependsOn: ['sketch_base'], params: { height: 'H' } },
  ];

  let lastId = 'extrude_main';
  if (wall > 0) {
    parameters.push({ name: 'WALL', valueMM: wall, minMM: 0.4, maxMM: 20 });
    features.push({ id: 'shell_body', kind: 'shell', dependsOn: [lastId], params: { thicknessMM: wall, openFace: 'top' } });
    lastId = 'shell_body';
  }
  if (holeCount > 0 && holeDia > 0) {
    parameters.push({ name: 'HOLE_DIA', valueMM: holeDia, minMM: 0.5, maxMM: 100 });
    features.push({ id: 'holes_mount', kind: 'hole-pattern', dependsOn: [lastId], params: { count: holeCount, diameterMM: holeDia, through: true } });
    lastId = 'holes_mount';
  }
  if (filletR > 0) {
    parameters.push({ name: 'FILLET_R', valueMM: filletR, minMM: 0.2, maxMM: 50 });
    features.push({ id: 'fillet_edges', kind: 'fillet', dependsOn: [lastId], params: { radiusMM: filletR } });
    lastId = 'fillet_edges';
  }
  if (process === 'injection') {
    features.push({ id: 'draft_walls', kind: 'draft', dependsOn: [lastId], params: { angleDeg: 1.5 } });
  }

  return { intent: prompt, process, material, parameters, features };
}

export function checkCopilotGraphDfm(graph: CopilotFeatureGraph): CopilotDfmViolation[] {
  const limits = PROCESS_LIMITS[graph.process];
  const out: CopilotDfmViolation[] = [];
  for (const f of graph.features) {
    if (f.kind === 'shell' && typeof f.params.thicknessMM === 'number' && f.params.thicknessMM < limits.minWall) {
      out.push({
        featureId: f.id,
        rule: 'min-wall',
        measured: f.params.thicknessMM,
        limit: limits.minWall,
        message: `Shell wall ${f.params.thicknessMM} mm is below ${graph.process} minimum ${limits.minWall} mm`,
      });
    }
    if (f.kind === 'hole-pattern' && typeof f.params.diameterMM === 'number' && f.params.diameterMM < limits.minHoleDia) {
      out.push({
        featureId: f.id,
        rule: 'min-hole-diameter',
        measured: f.params.diameterMM,
        limit: limits.minHoleDia,
        message: `Hole diameter Ø${f.params.diameterMM} mm is below ${graph.process} minimum Ø${limits.minHoleDia} mm`,
      });
    }
    if (f.kind === 'fillet' && typeof f.params.radiusMM === 'number' && f.params.radiusMM < limits.minFillet) {
      out.push({
        featureId: f.id,
        rule: 'min-fillet-radius',
        measured: f.params.radiusMM,
        limit: limits.minFillet,
        message: `Fillet R${f.params.radiusMM} mm is below ${graph.process} minimum R${limits.minFillet} mm`,
      });
    }
    if (f.kind === 'draft' && typeof f.params.angleDeg === 'number' && f.params.angleDeg < limits.minDraft) {
      out.push({
        featureId: f.id,
        rule: 'min-draft-deg',
        measured: f.params.angleDeg,
        limit: limits.minDraft,
        message: `Draft ${f.params.angleDeg}° is below ${graph.process} minimum ${limits.minDraft}°`,
      });
    }
  }
  return out;
}

/**
 * Deterministically repairs DFM violations on a synthesized parametric feature graph and re-verifies.
 */
export function autoRepairGraphDfm(graph: CopilotFeatureGraph): CopilotRepairReport {
  const violationsBefore = checkCopilotGraphDfm(graph);
  const appliedFixes: string[] = [];
  const byFeature = new Map(violationsBefore.map(v => [v.featureId, v]));

  const repairedFeatures = graph.features.map(f => {
    const v = byFeature.get(f.id);
    if (!v) return f;
    if (v.rule === 'min-wall') {
      appliedFixes.push(`Increased ${f.id}.thicknessMM ${v.measured} -> ${v.limit} mm`);
      return { ...f, params: { ...f.params, thicknessMM: v.limit } };
    }
    if (v.rule === 'min-hole-diameter') {
      appliedFixes.push(`Widened ${f.id}.diameterMM ${v.measured} -> ${v.limit} mm`);
      return { ...f, params: { ...f.params, diameterMM: v.limit } };
    }
    if (v.rule === 'min-fillet-radius') {
      appliedFixes.push(`Increased ${f.id}.radiusMM ${v.measured} -> ${v.limit} mm`);
      return { ...f, params: { ...f.params, radiusMM: v.limit } };
    }
    if (v.rule === 'min-draft-deg') {
      appliedFixes.push(`Increased ${f.id}.angleDeg ${v.measured} -> ${v.limit}°`);
      return { ...f, params: { ...f.params, angleDeg: v.limit } };
    }
    return f;
  });

  const repairedGraph: CopilotFeatureGraph = { ...graph, features: repairedFeatures };
  const violationsAfter = checkCopilotGraphDfm(repairedGraph);
  return {
    repairedGraph,
    violationsBefore,
    violationsAfter,
    appliedFixes,
    fullyResolved: violationsAfter.length === 0,
  };
}
