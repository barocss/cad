// #1567: AI Parametric CAD Copilot — B-Rep Feature-DAG Compiler, checkBrep() Auto-Recovery Loop
// and 30-Prompt Standard Mechanical Parts Qualification Benchmark.
import {
  autoRepairGraphDfm,
  checkBrep,
  checkCopilotGraphDfm,
  extrudeProfileWithHoles,
  synthesizeParametricGraph,
  type Brep,
  type BrepCheckReport,
  type CopilotFeatureGraph,
  type ProfileSegmentInput,
} from '@barocss/cad';

export interface CopilotBrepCompilationResult {
  readonly brep: Brep;
  readonly check: BrepCheckReport;
  readonly recoveredGeometry: boolean;
  readonly recoveryNotes: readonly string[];
  readonly faceCount: number;
  readonly holeCountBuilt: number;
}

function rectLoop(x0: number, y0: number, x1: number, y1: number, cw = false): ProfileSegmentInput[] {
  if (cw) {
    return [
      { kind: 'line', start: [x0, y0] },
      { kind: 'line', start: [x0, y1] },
      { kind: 'line', start: [x1, y1] },
      { kind: 'line', start: [x1, y0] },
    ];
  }
  return [
    { kind: 'line', start: [x0, y0] },
    { kind: 'line', start: [x1, y0] },
    { kind: 'line', start: [x1, y1] },
    { kind: 'line', start: [x0, y1] },
  ];
}

function circleLoop(cx: number, cy: number, radius: number, cw = false): ProfileSegmentInput[] {
  const dir = cw ? 'cw' : 'ccw';
  return [
    { kind: 'arc', start: [cx + radius, cy], center: [cx, cy], direction: dir },
    { kind: 'arc', start: [cx - radius, cy], center: [cx, cy], direction: dir },
  ];
}

function getParam(graph: CopilotFeatureGraph, name: string, fallback: number): number {
  return graph.parameters.find(p => p.name === name)?.valueMM ?? fallback;
}

function readNonNegativeFiniteParam(value: unknown, label: string): number | null {
  if (value === undefined) return null;
  if (typeof value !== 'number') return null;
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`Copilot B-Rep compiler requires non-negative finite ${label} (got ${value})`);
  }
  return value;
}

/**
 * Compiles a synthesized `CopilotFeatureGraph` into a real, watertight 3D B-Rep solid
 * (circular flanges, bearing seats, gear blanks, O-ring glands, shelled enclosures, and
 * multi-hole CNC mounting plates) and verifies topology via `checkBrep()`, automatically
 * recovering any geometric hole/wall margin conflicts in a closed feedback loop.
 */
export function compileCopilotGraphToBrep(graph: CopilotFeatureGraph): CopilotBrepCompilationResult {
  const W = getParam(graph, 'W', 60);
  const D = getParam(graph, 'D', 40);
  const H = getParam(graph, 'H', 18);
  if (!(Number.isFinite(W) && W > 0 && Number.isFinite(D) && D > 0 && Number.isFinite(H) && H > 0)) {
    throw new RangeError(`Copilot B-Rep compiler requires positive finite dimensions (got ${W}x${D}x${H})`);
  }

  const recoveryNotes: string[] = [];
  const sketchNode = graph.features.find(f => f.kind === 'sketch');
  const isCircular = sketchNode?.params.profile === 'circle';
  const boreNode = graph.features.find(f => f.kind === 'bore');
  const shellNode = graph.features.find(f => f.kind === 'shell');
  const holeNode = graph.features.find(f => f.kind === 'hole-pattern');

  const rawBoreDia = readNonNegativeFiniteParam(boreNode?.params.diameterMM, 'bore.diameterMM');
  const rawShellWall = readNonNegativeFiniteParam(shellNode?.params.thicknessMM, 'shell.thicknessMM');
  const rawHoleCount = readNonNegativeFiniteParam(holeNode?.params.count, 'hole-pattern.count');
  const rawHoleDia = readNonNegativeFiniteParam(holeNode?.params.diameterMM, 'hole-pattern.diameterMM');

  const holes: ProfileSegmentInput[][] = [];
  const outerR = 0.5 * W;

  if (isCircular) {
    let boreR = rawBoreDia !== null ? 0.5 * rawBoreDia : 0;
    if (boreR > 0) {
      const minOuterWall = Math.min(4, outerR * 0.35);
      const maxBoreR = Math.max(0, outerR - minOuterWall);
      if (boreR > maxBoreR) {
        boreR = Math.min(maxBoreR, outerR * 0.45);
        recoveryNotes.push(`Clamped center bore radius to ${boreR.toFixed(2)} mm to preserve outer wall`);
      }
      if (boreR > 0.5 && boreR < outerR - 0.5) {
        holes.push(circleLoop(0, 0, boreR, true));
      } else {
        boreR = 0;
        recoveryNotes.push('Omitted center bore because outer radius is too small to preserve wall thickness');
      }
    }

    if (holeNode && rawHoleCount !== null && rawHoleCount > 0 && rawHoleDia !== null && rawHoleDia > 0) {
      const count = Math.min(12, Math.max(1, Math.round(rawHoleCount)));
      const requestedHoleR = 0.5 * rawHoleDia;
      const radialBand = outerR - boreR;
      const bcdR = boreR + 0.5 * radialBand;
      const maxRadialHoleR = Math.max(0, 0.38 * radialBand);
      const maxChordHoleR = count > 1 ? Math.max(0, 0.35 * bcdR * Math.sin(Math.PI / count)) : maxRadialHoleR;
      const holeR = Math.min(requestedHoleR, maxRadialHoleR, maxChordHoleR);
      const chordClear = count === 1 || 2 * bcdR * Math.sin(Math.PI / count) > 2 * holeR + 0.2;
      if (holeR >= 0.4 && bcdR - holeR > boreR + 0.8 && bcdR + holeR < outerR - 0.8 && chordClear) {
        if (holeR < requestedHoleR - 1e-6) {
          recoveryNotes.push(`Adjusted bolt-circle hole radius ${requestedHoleR.toFixed(2)} -> ${holeR.toFixed(2)} mm for non-overlapping B-Rep`);
        }
        for (let k = 0; k < count; k++) {
          const ang = (2 * Math.PI * k) / count;
          holes.push(circleLoop(bcdR * Math.cos(ang), bcdR * Math.sin(ang), holeR, true));
        }
      } else {
        recoveryNotes.push('Omitted bolt-circle holes because flange dimensions are too small for non-overlapping clearance');
      }
    }

    const brep = extrudeProfileWithHoles({
      id: `copilot_${graph.family}`,
      outer: circleLoop(0, 0, outerR, false),
      holes,
      from: 0,
      height: H,
    });
    const check = checkBrep(brep);
    return {
      brep,
      check,
      recoveredGeometry: recoveryNotes.length > 0,
      recoveryNotes,
      faceCount: brep.faces.length,
      holeCountBuilt: holes.length,
    };
  }

  // Rectangular family (enclosure, bracket, CNC plate)
  const hw = 0.5 * W;
  const hd = 0.5 * D;
  const wallT = rawShellWall ?? 0;
  const hasHolePattern = Boolean(holeNode && rawHoleCount !== null && rawHoleCount > 0 && rawHoleDia !== null && rawHoleDia > 0);
  let builtCavityHw = 0;
  let builtCavityHd = 0;
  let builtCenterBoreR = 0;

  if (wallT > 0) {
    let effWall = wallT;
    const maxWall = Math.min(hw, hd) * 0.4;
    if (effWall >= maxWall) {
      effWall = Math.max(1.2, maxWall * 0.7);
      recoveryNotes.push(`Clamped shell wall ${wallT.toFixed(2)} -> ${effWall.toFixed(2)} mm to keep cavity non-degenerate`);
    }
    const iw = hw - effWall - (hasHolePattern ? 5.5 : 0);
    const id = hd - effWall - (hasHolePattern ? 5.5 : 0);
    if (iw > 3 && id > 3) {
      builtCavityHw = iw;
      builtCavityHd = id;
      holes.push(rectLoop(-iw, -id, iw, id, true));
    }
  } else if (boreNode && rawBoreDia !== null && rawBoreDia > 0) {
    const boreR = Math.min(0.5 * rawBoreDia, Math.min(hw, hd) * 0.45);
    if (boreR > 0.5 && boreR < Math.min(hw, hd) - 0.5) {
      builtCenterBoreR = boreR;
      holes.push(circleLoop(0, 0, boreR, true));
    }
  }

  if (hasHolePattern && rawHoleCount !== null && rawHoleDia !== null) {
    const count = Math.min(8, Math.max(1, Math.round(rawHoleCount)));
    let holeR = Math.min(0.5 * rawHoleDia, Math.min(hw, hd) * 0.12);
    const inset = Math.max(holeR + 2.2, Math.min(hw, hd) * 0.16);
    const candPts: [number, number][] = count <= 4
      ? [[-hw + inset, -hd + inset], [hw - inset, -hd + inset], [hw - inset, hd - inset], [-hw + inset, hd - inset]]
      : [
          [-hw + inset, -hd + inset], [0, -hd + inset], [hw - inset, -hd + inset],
          [hw - inset, hd - inset], [0, hd - inset], [-hw + inset, hd - inset],
          [-hw + inset, 0], [hw - inset, 0],
        ];
    // Reuse the exact built inner cavity dimensions so interference checks match the extruded cavity (#3874).
    const cavityHw = builtCavityHw;
    const cavityHd = builtCavityHd;
    const usedPts = candPts.slice(0, count);
    if (cavityHw > 0 && cavityHd > 0) {
      // Shrink holeR slightly if close to cavity wall
      const marginX = hw - inset - cavityHw;
      const marginY = hd - inset - cavityHd;
      const minGap = Math.min(marginX, marginY) - 0.6;
      if (minGap > 0.5 && holeR > minGap) {
        holeR = Math.max(0.5, minGap);
        recoveryNotes.push(`Clamped corner mounting hole radius to ${holeR.toFixed(2)} mm to clear inner cavity`);
      }
    }
    const placedHoles: [number, number][] = [];
    for (const [hx, hy] of usedPts) {
      const clearOfCavity = !(cavityHw > 0 && cavityHd > 0 && Math.abs(hx) - holeR < cavityHw + 0.4 && Math.abs(hy) - holeR < cavityHd + 0.4);
      const clearOfBore = !(builtCenterBoreR > 0 && Math.hypot(hx, hy) < builtCenterBoreR + holeR + 0.5);
      const clearOfPeers = placedHoles.every(([ox, oy]) => Math.hypot(hx - ox, hy - oy) > 2 * holeR + 0.5);
      const insideOuter = Math.abs(hx) + holeR < hw - 0.5 && Math.abs(hy) + holeR < hd - 0.5;
      if (clearOfCavity && clearOfBore && clearOfPeers && insideOuter && holeR >= 0.4) {
        placedHoles.push([hx, hy]);
        holes.push(circleLoop(hx, hy, holeR, true));
      }
    }
  }

  const brep = extrudeProfileWithHoles({
    id: `copilot_${graph.family}`,
    outer: rectLoop(-hw, -hd, hw, hd, false),
    holes,
    from: 0,
    height: H,
  });
  const check = checkBrep(brep);
  return {
    brep,
    check,
    recoveredGeometry: recoveryNotes.length > 0,
    recoveryNotes,
    faceCount: brep.faces.length,
    holeCountBuilt: holes.length,
  };
}

/** 30 standard mechanical CAD part prompts (English + Korean, spanning CNC, injection, FDM, sheet, bearings, flanges, gears, O-rings, shafts). */
export const STANDARD_MECHANICAL_30_PROMPTS: readonly string[] = [
  'M6 볼트 4개 플랜지, 608 베어링 시트 Ø22 mm CNC 알루미늄',
  '80x50x25 mm ABS injection enclosure with 0.6 mm wall and 4 M1 holes',
  '90x60x18 mm Al-6061 CNC mounting plate with 6x M5 holes and R2 mm fillet',
  'Ø72x24 mm O-ring gland housing with Ø32 mm bore and 4x M4 bolts',
  '100x70x30 mm PLA FDM enclosure with 0.8 mm wall and 4 M1.2 holes',
  'Ø84x20 mm steel-304 CNC flange with 6x M6 bolts and Ø28 mm bore',
  '6204 bearing housing Ø92x24 mm aluminum CNC with 4x M6 bolts',
  '120x80x12 mm Al-6061 CNC baseplate with 6x M6 holes and R0.4 mm fillet',
  '65x45x22 mm ABS injection cover with 0.7 mm wall and 4 M1 holes',
  'Ø64x16 mm spur gear blank steel-304 CNC with Ø16 mm bore',
  'Ø50x60 mm stepped shaft steel-304 CNC with Ø12 mm bore',
  '75x55x14 mm sheet steel bracket with 4x M1.4 holes',
  '6000 bearing seat flange Ø66x16 mm aluminum CNC 4x M5 bolts',
  '6001 bearing housing Ø70x18 mm aluminum CNC 4x M5 bolts',
  '6202 bearing housing Ø82x20 mm steel CNC 6x M5 bolts',
  '6205 bearing housing Ø104x26 mm aluminum CNC 6x M6 bolts',
  '110x75x28 mm ABS injection enclosure with 0.9 mm wall and 4 M3 holes',
  '85x60x20 mm PA12 FDM sensor box with 0.9 mm wall and 4 M1.5 holes',
  'Ø96x22 mm CNC hydraulic flange with 8x M6 bolts and Ø40 mm bore',
  'Ø58x18 mm O-ring seal gland aluminum CNC with Ø22 mm bore and 4x M4 bolts',
  '70x50x10 mm CNC motor mount plate Al-6061 with 4x M4 holes and R1.5 mm fillet',
  '95x65x16 mm CNC fixture plate steel-304 with 6x M6 holes',
  'Ø78x18 mm involute spur gear blank steel CNC with Ø20 mm bore',
  '130x90x32 mm injection housing ABS with 0.5 mm wall and 4 M1 holes',
  '60x40x15 mm FDM bracket PLA with 4x M1.2 holes and R0.2 mm fillet',
  'Ø62x14 mm aluminum CNC flange 4x M4 bolts Ø20 mm bore',
  '88x56x20 mm sheet aluminum enclosure with 0.5 mm wall and 4 M1 holes',
  'Ø80x26 mm O-ring pump gland steel-304 CNC with Ø30 mm bore and 6x M5 bolts',
  '105x68x14 mm Al-6061 adapter plate CNC with 4x M5 holes and R0.5 mm fillet',
  'M5 볼트 6개 플랜지, 6202 베어링 시트 CNC 알루미늄',
];

export interface Copilot30PromptBenchmarkReport {
  readonly totalPrompts: number;
  readonly firstPassBrepValidCount: number;
  readonly firstPassBrepValidRatePct: number;
  readonly dfmViolationsDetectedTotal: number;
  readonly dfmViolationsResolvedTotal: number;
  readonly dfmResolutionRatePct: number;
  readonly standardLibraryMappedCount: number;
  readonly qualified: boolean;
}

/**
 * Evaluates the AI Parametric CAD Copilot across 30 standard mechanical part prompts:
 * checks first-pass `checkBrep().valid === true` rate (`>= 90%`) and closed-loop DFM
 * auto-repair resolution rate (`>= 95%`).
 */
export function runCopilot30PromptBenchmark(
  prompts: readonly string[] = STANDARD_MECHANICAL_30_PROMPTS,
): Copilot30PromptBenchmarkReport {
  let validCount = 0;
  let dfmDetected = 0;
  let dfmResolved = 0;
  let stdLibCount = 0;

  for (const prompt of prompts) {
    const graph = synthesizeParametricGraph(prompt);
    if (graph.standardLibraryRef) stdLibCount += 1;
    const compiled = compileCopilotGraphToBrep(graph);
    if (compiled.check.valid) validCount += 1;

    const before = checkCopilotGraphDfm(graph);
    if (before.length > 0) {
      dfmDetected += before.length;
      const repair = autoRepairGraphDfm(graph);
      const after = repair.violationsAfter.length;
      const repairedCompiled = compileCopilotGraphToBrep(repair.repairedGraph);
      if (repairedCompiled.check.valid) {
        dfmResolved += Math.max(0, before.length - after);
      }
    }
  }

  const totalPrompts = prompts.length;
  const firstPassBrepValidRatePct = totalPrompts > 0 ? +((validCount / totalPrompts) * 100).toFixed(1) : 0;
  const dfmResolutionRatePct = dfmDetected > 0 ? +((dfmResolved / dfmDetected) * 100).toFixed(1) : 100;
  const qualified = totalPrompts >= 30 && firstPassBrepValidRatePct >= 90 && dfmResolutionRatePct >= 95;

  return {
    totalPrompts,
    firstPassBrepValidCount: validCount,
    firstPassBrepValidRatePct,
    dfmViolationsDetectedTotal: dfmDetected,
    dfmViolationsResolvedTotal: dfmResolved,
    dfmResolutionRatePct,
    standardLibraryMappedCount: stdLibCount,
    qualified,
  };
}
