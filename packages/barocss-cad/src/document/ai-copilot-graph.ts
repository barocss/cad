// #1567: AI Parametric CAD Copilot — Intent/Prompt -> Constraint Feature Graph,
// Parameter Impact Analysis, Feature-DAG SVG & Auto-DFM Repair Loop.

export type CopilotPartFamily =
  | 'enclosure'
  | 'flange'
  | 'bearing-housing'
  | 'gear-blank'
  | 'shaft'
  | 'oring-gland'
  | 'bracket'
  | 'plate';

export interface CopilotParameter {
  readonly name: string;
  readonly valueMM: number;
  readonly minMM?: number;
  readonly maxMM?: number;
  readonly expression?: string;
}

export interface CopilotFeatureNode {
  readonly id: string;
  readonly kind: 'sketch' | 'extrude' | 'shell' | 'hole-pattern' | 'fillet' | 'draft' | 'bore' | 'groove';
  readonly dependsOn: readonly string[];
  readonly params: Readonly<Record<string, number | string | boolean>>;
}

export interface CopilotFeatureGraph {
  readonly intent: string;
  readonly family: CopilotPartFamily;
  readonly process: 'fdm' | 'cnc' | 'injection' | 'sheet';
  readonly material: string;
  readonly standardLibraryRef?: string;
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

const BEARING_CATALOG: Readonly<Record<string, { readonly boreMM: number; readonly odMM: number; readonly widthMM: number }>> = {
  '608': { boreMM: 8, odMM: 22, widthMM: 7 },
  '6000': { boreMM: 10, odMM: 26, widthMM: 8 },
  '6001': { boreMM: 12, odMM: 28, widthMM: 8 },
  '6202': { boreMM: 15, odMM: 35, widthMM: 11 },
  '6204': { boreMM: 20, odMM: 47, widthMM: 14 },
  '6205': { boreMM: 25, odMM: 52, widthMM: 15 },
};

/**
 * Synthesizes a constrained parametric feature graph from a natural-language CAD intent string
 * (English or Korean), extracting dimensions (`WxDxH mm`, `ØODxH mm`), standard mechanical library
 * specs (608/6204 bearing seats, M-series bolt circles, O-ring glands, spur gear blanks, stepped shafts),
 * wall thickness, fillets, material, and manufacturing process.
 */
export function synthesizeParametricGraph(prompt: string): CopilotFeatureGraph {
  const trimmed = prompt.trim();
  if (!trimmed) {
    throw new RangeError('synthesizeParametricGraph requires a non-empty intent prompt');
  }
  const lower = trimmed.toLowerCase();

  // Detect standard bearing reference (e.g., 608, 6204)
  const bearingMatch = /\b(608|6000|6001|6202|6204|6205)\b/.exec(trimmed);
  const bearingSpec = bearingMatch ? BEARING_CATALOG[bearingMatch[1]] : undefined;

  const isBearing = Boolean(bearingSpec) || lower.includes('bearing') || trimmed.includes('베어링');
  const isFlange = lower.includes('flange') || trimmed.includes('플랜지');
  const isGear = lower.includes('gear') || trimmed.includes('기어');
  const isOring = lower.includes('o-ring') || lower.includes('oring') || trimmed.includes('오링');
  const isShaft = lower.includes('shaft') || trimmed.includes('샤프트') || trimmed.includes('축');
  const isBracket = lower.includes('bracket') || trimmed.includes('브래킷');
  const isEnclosure = lower.includes('enclosure') || lower.includes('housing') || lower.includes('box') || lower.includes('cover') || trimmed.includes('인클로저') || trimmed.includes('하우징');

  const family: CopilotPartFamily =
    isFlange ? 'flange'
      : isBearing ? 'bearing-housing'
        : isGear ? 'gear-blank'
          : isOring ? 'oring-gland'
            : isShaft ? 'shaft'
              : isEnclosure ? 'enclosure'
                : isBracket ? 'bracket'
                  : 'plate';

  // Parse WxDxH or ØODxH dimensions
  const dimMatch = /(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*mm/i.exec(trimmed);
  const cylMatch = /[øØ]\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*mm/i.exec(trimmed);
  const boreMatch = /(?:bore|내경|시트)\s*[øØ]?\s*(\d+(?:\.\d+)?)\s*mm/i.exec(trimmed);

  const defaultOd = bearingSpec ? Math.max(58, bearingSpec.odMM + 38) : 68;
  const width = dimMatch ? Number(dimMatch[1]) : cylMatch ? Number(cylMatch[1]) : defaultOd;
  const depth = dimMatch ? Number(dimMatch[2]) : cylMatch ? Number(cylMatch[1]) : (family === 'flange' || family === 'bearing-housing' || family === 'gear-blank' || family === 'oring-gland' || family === 'shaft' ? width : 44);
  const height = dimMatch ? Number(dimMatch[3]) : cylMatch ? Number(cylMatch[2]) : (bearingSpec ? Math.max(14, bearingSpec.widthMM + 8) : (family === 'shaft' ? 60 : 18));

  const wallMatch = /(\d+(?:\.\d+)?)\s*mm\s*wall|wall\s*(?:thickness\s*)?(\d+(?:\.\d+)?)\s*mm|벽\s*두께\s*(\d+(?:\.\d+)?)\s*mm/i.exec(trimmed);
  const wall = wallMatch
    ? Number(wallMatch[1] ?? wallMatch[2] ?? wallMatch[3])
    : (family === 'enclosure' ? 2.0 : 0);

  // Parse bolt/hole pattern (English `4x M6`, `4 M1 holes` or Korean `M6 볼트 4개`, `Ø5 홀 6개`)
  const holeEn = /(\d+)\s*(?:x\s*)?(?:m(\d+(?:\.\d+)?)|[øØ](\d+(?:\.\d+)?))/i.exec(trimmed);
  const holeKo = /(?:m(\d+(?:\.\d+)?)|[øØ](\d+(?:\.\d+)?))\s*(?:볼트|홀|구멍|나사)?\s*(\d+)\s*개/i.exec(trimmed);
  let holeCount = 0;
  let holeDia = 0;
  if (holeEn) {
    holeCount = Number(holeEn[1]);
    holeDia = Number(holeEn[2] ? Number(holeEn[2]) + 0.2 : holeEn[3]);
  } else if (holeKo) {
    holeCount = Number(holeKo[3]);
    holeDia = Number(holeKo[1] ? Number(holeKo[1]) + 0.2 : holeKo[2]);
  } else if (family === 'flange' || family === 'bearing-housing') {
    holeCount = 4;
    holeDia = 5.5;
  }

  const filletMatch = /(?:fillet|필렛|r)\s*(\d+(?:\.\d+)?)\s*mm/i.exec(trimmed);
  const filletR = filletMatch ? Number(filletMatch[1]) : (family === 'enclosure' ? 2.0 : 0);

  const boreDia = boreMatch
    ? Number(boreMatch[1])
    : bearingSpec
      ? bearingSpec.odMM
      : family === 'gear-blank'
        ? Math.max(8, Math.round(width * 0.25))
        : family === 'flange' || family === 'oring-gland'
          ? Math.max(12, Math.round(width * 0.35))
          : 0;

  const process: CopilotFeatureGraph['process'] =
    lower.includes('injection') || lower.includes('mold') || trimmed.includes('사출') ? 'injection'
      : lower.includes('cnc') || lower.includes('mill') || lower.includes('lathe') || trimmed.includes('절삭') || family === 'flange' || family === 'bearing-housing' || family === 'gear-blank' || family === 'shaft' || family === 'oring-gland' ? 'cnc'
        : lower.includes('sheet') || trimmed.includes('판금') ? 'sheet'
          : 'fdm';

  const material = lower.includes('aluminum') || lower.includes('6061') || lower.includes('al-') || trimmed.includes('알루미늄') ? 'al-6061'
    : lower.includes('abs') ? 'abs'
      : lower.includes('steel') || lower.includes('304') || trimmed.includes('스틸') || trimmed.includes('강') ? 'steel-304'
        : lower.includes('nylon') || lower.includes('pa12') ? 'pa12'
          : 'pla';

  const isCircular = family === 'flange' || family === 'bearing-housing' || family === 'gear-blank' || family === 'oring-gland' || family === 'shaft';

  const parameters: CopilotParameter[] = [
    { name: 'W', valueMM: width, minMM: 5, maxMM: 1000 },
    { name: 'D', valueMM: depth, minMM: 5, maxMM: 1000 },
    { name: 'H', valueMM: height, minMM: 2, maxMM: 500 },
  ];
  const features: CopilotFeatureNode[] = [
    {
      id: 'sketch_base',
      kind: 'sketch',
      dependsOn: [],
      params: isCircular
        ? { profile: 'circle', outerDiameter: 'W' }
        : { profile: 'rectangle', width: 'W', depth: 'D' },
    },
    { id: 'extrude_main', kind: 'extrude', dependsOn: ['sketch_base'], params: { height: 'H' } },
  ];

  let lastId = 'extrude_main';
  if (boreDia > 0 && boreDia < Math.min(width, depth) * 0.72) {
    parameters.push({ name: 'BORE_DIA', valueMM: boreDia, minMM: 2, maxMM: Math.min(width, depth) * 0.75 });
    features.push({
      id: 'bore_center',
      kind: 'bore',
      dependsOn: [lastId],
      params: { diameterMM: boreDia, standard: bearingMatch ? `ISO-${bearingMatch[1]}` : 'custom', through: true },
    });
    lastId = 'bore_center';
  }
  if (wall > 0) {
    parameters.push({ name: 'WALL', valueMM: wall, minMM: 0.4, maxMM: 20 });
    features.push({ id: 'shell_body', kind: 'shell', dependsOn: [lastId], params: { thicknessMM: wall, openFace: 'top' } });
    lastId = 'shell_body';
  }
  if (isOring) {
    const grooveW = 3.2;
    parameters.push({ name: 'GROOVE_W', valueMM: grooveW, minMM: 1.5, maxMM: 10 });
    features.push({
      id: 'oring_groove',
      kind: 'groove',
      dependsOn: [lastId],
      params: { widthMM: grooveW, depthMM: 1.8, standard: 'AS568' },
    });
    lastId = 'oring_groove';
  }
  if (holeCount > 0 && holeDia > 0) {
    parameters.push({ name: 'HOLE_DIA', valueMM: holeDia, minMM: 0.5, maxMM: 100 });
    features.push({
      id: 'holes_mount',
      kind: 'hole-pattern',
      dependsOn: [lastId],
      params: { count: holeCount, diameterMM: holeDia, pattern: isCircular ? 'bolt-circle' : 'corner-grid', through: true },
    });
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

  const standardLibraryRef = bearingMatch
    ? `bearing.ts (ISO ${bearingMatch[1]})`
    : isGear
      ? 'gear.ts (ISO 53)'
      : isOring
        ? 'oring.ts (AS568)'
        : isShaft
          ? 'shaft.ts (DIN 748)'
          : undefined;

  return {
    intent: trimmed,
    family,
    process,
    material,
    ...(standardLibraryRef ? { standardLibraryRef } : {}),
    parameters,
    features,
  };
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
 * Deterministically repairs DFM violations on a synthesized parametric feature graph,
 * synchronizes parameter values, and re-verifies zero remaining violations.
 */
export function autoRepairGraphDfm(graph: CopilotFeatureGraph): CopilotRepairReport {
  const violationsBefore = checkCopilotGraphDfm(graph);
  const appliedFixes: string[] = [];
  const byFeature = new Map(violationsBefore.map(v => [v.featureId, v]));
  const paramUpdates = new Map<string, number>();

  const repairedFeatures = graph.features.map(f => {
    const v = byFeature.get(f.id);
    if (!v) return f;
    if (v.rule === 'min-wall') {
      appliedFixes.push(`Increased ${f.id}.thicknessMM ${v.measured} -> ${v.limit} mm`);
      paramUpdates.set('WALL', v.limit);
      return { ...f, params: { ...f.params, thicknessMM: v.limit } };
    }
    if (v.rule === 'min-hole-diameter') {
      appliedFixes.push(`Widened ${f.id}.diameterMM ${v.measured} -> ${v.limit} mm`);
      paramUpdates.set('HOLE_DIA', v.limit);
      return { ...f, params: { ...f.params, diameterMM: v.limit } };
    }
    if (v.rule === 'min-fillet-radius') {
      appliedFixes.push(`Increased ${f.id}.radiusMM ${v.measured} -> ${v.limit} mm`);
      paramUpdates.set('FILLET_R', v.limit);
      return { ...f, params: { ...f.params, radiusMM: v.limit } };
    }
    if (v.rule === 'min-draft-deg') {
      appliedFixes.push(`Increased ${f.id}.angleDeg ${v.measured} -> ${v.limit}°`);
      return { ...f, params: { ...f.params, angleDeg: v.limit } };
    }
    return f;
  });

  const repairedParams = graph.parameters.map(p =>
    paramUpdates.has(p.name) ? { ...p, valueMM: paramUpdates.get(p.name)! } : p,
  );
  const repairedGraph: CopilotFeatureGraph = {
    ...graph,
    parameters: repairedParams,
    features: repairedFeatures,
  };
  const violationsAfter = checkCopilotGraphDfm(repairedGraph);
  return {
    repairedGraph,
    violationsBefore,
    violationsAfter,
    appliedFixes,
    fullyResolved: violationsAfter.length === 0,
  };
}

/**
 * Traces all downstream features affected when `paramName` changes in the Feature-DAG.
 */
export function computeParameterImpact(graph: CopilotFeatureGraph, paramName: string): readonly string[] {
  const direct = new Set<string>();
  const mapParamToFeatureKind: Record<string, CopilotFeatureNode['kind']> = {
    W: 'sketch',
    D: 'sketch',
    H: 'extrude',
    BORE_DIA: 'bore',
    WALL: 'shell',
    HOLE_DIA: 'hole-pattern',
    FILLET_R: 'fillet',
    GROOVE_W: 'groove',
  };
  const directKind = mapParamToFeatureKind[paramName];
  for (const f of graph.features) {
    if (f.kind === directKind || Object.values(f.params).includes(paramName)) {
      direct.add(f.id);
    }
  }
  const impacted = new Set<string>(direct);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of graph.features) {
      if (!impacted.has(f.id) && f.dependsOn.some(d => impacted.has(d))) {
        impacted.add(f.id);
        changed = true;
      }
    }
  }
  return graph.features.filter(f => impacted.has(f.id)).map(f => f.id);
}

/**
 * Renders an interactive Constraint Feature-DAG SVG visualizing parameters, feature causality,
 * DFM violations (red/amber), auto-repaired nodes (emerald), and parameter impact highlighting.
 */
export function renderCopilotFeatureDagSvg(
  graph: CopilotFeatureGraph,
  options?: {
    readonly violations?: readonly CopilotDfmViolation[];
    readonly repairedFeatureIds?: readonly string[];
    readonly highlightedParam?: string;
  },
): string {
  const W = 500, H = 205;
  const violatedSet = new Set((options?.violations ?? []).map(v => v.featureId));
  const repairedSet = new Set(options?.repairedFeatureIds ?? []);
  const impactedSet = new Set(options?.highlightedParam ? computeParameterImpact(graph, options.highlightedParam) : []);

  const markup: string[] = [];
  // Top row: parameter pills
  const pCount = Math.max(1, graph.parameters.length);
  const pStep = (W - 28) / pCount;
  graph.parameters.forEach((p, idx) => {
    const x = 14 + idx * pStep;
    const pw = Math.min(82, pStep - 6);
    const active = options?.highlightedParam === p.name;
    markup.push(
      `<rect x="${x.toFixed(1)}" y="34" width="${pw.toFixed(1)}" height="24" rx="4" fill="${active ? '#1e3a8a' : '#1e293b'}" stroke="${active ? '#38bdf8' : '#475569'}" stroke-width="1.2"/>`,
      `<text x="${(x + pw * 0.5).toFixed(1)}" y="49" fill="#f8fafc" font-family="monospace" font-size="8.5" text-anchor="middle">${p.name}=${p.valueMM}</text>`,
    );
  });

  // Bottom row: feature DAG nodes connected left-to-right
  const fCount = Math.max(1, graph.features.length);
  const fStep = (W - 28) / fCount;
  const nodePos = new Map<string, { cx: number; cy: number; x: number; w: number }>();

  graph.features.forEach((f, idx) => {
    const x = 14 + idx * fStep;
    const fw = Math.min(92, fStep - 10);
    const y = 96;
    nodePos.set(f.id, { cx: x + fw * 0.5, cy: y + 26, x, w: fw });
  });

  // Edges between features
  for (const f of graph.features) {
    const dst = nodePos.get(f.id);
    if (!dst) continue;
    for (const dep of f.dependsOn) {
      const src = nodePos.get(dep);
      if (!src) continue;
      markup.push(
        `<line x1="${(src.x + src.w).toFixed(1)}" y1="${src.cy}" x2="${dst.x.toFixed(1)}" y2="${dst.cy}" stroke="#64748b" stroke-width="1.5"/>`,
      );
    }
  }

  // Feature boxes
  for (const f of graph.features) {
    const pos = nodePos.get(f.id)!;
    const isViol = violatedSet.has(f.id);
    const isRep = repairedSet.has(f.id);
    const isImp = impactedSet.has(f.id);
    const fill = isViol ? '#450a0a' : isRep ? '#064e3b' : isImp ? '#172554' : '#1e293b';
    const stroke = isViol ? '#ef4444' : isRep ? '#22c55e' : isImp ? '#38bdf8' : '#64748b';
    const badge = isViol ? 'DFM FAIL' : isRep ? 'AUTO-FIX' : f.kind.toUpperCase();
    const detail =
      f.kind === 'shell' ? `t=${f.params.thicknessMM}mm`
        : f.kind === 'hole-pattern' ? `${f.params.count}×Ø${f.params.diameterMM}`
          : f.kind === 'bore' ? `Ø${f.params.diameterMM}`
            : f.kind === 'fillet' ? `R${f.params.radiusMM}`
              : f.kind === 'draft' ? `${f.params.angleDeg}°`
                : f.id;
    markup.push(
      `<rect x="${pos.x.toFixed(1)}" y="96" width="${pos.w.toFixed(1)}" height="52" rx="5" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`,
      `<text x="${pos.cx.toFixed(1)}" y="114" fill="${stroke}" font-family="monospace" font-size="7.5" font-weight="bold" text-anchor="middle">${badge}</text>`,
      `<text x="${pos.cx.toFixed(1)}" y="128" fill="#f8fafc" font-family="monospace" font-size="8" text-anchor="middle">${f.id.slice(0, 12)}</text>`,
      `<text x="${pos.cx.toFixed(1)}" y="141" fill="#cbd5e1" font-family="monospace" font-size="7.5" text-anchor="middle">${String(detail).slice(0, 12)}</text>`,
    );
  }

  const libTag = graph.standardLibraryRef ? ` · LIB: ${graph.standardLibraryRef}` : '';
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="14" y="20" fill="#f8fafc" font-family="monospace" font-size="10.5" font-weight="bold">FEATURE DAG · ${graph.family.toUpperCase()} · ${graph.process.toUpperCase()} (${graph.material})${libTag}</text>`,
    ...markup,
    `<text x="14" y="${H - 12}" fill="#94a3b8" font-family="monospace" font-size="8.5">Params: ${graph.parameters.length} · Features: ${graph.features.length} · DFM Violations: ${violatedSet.size} · Auto-Fixed: ${repairedSet.size}</text>`,
    `</svg>`,
  ].join('');
}
