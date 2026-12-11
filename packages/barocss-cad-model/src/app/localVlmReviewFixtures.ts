// Pure StudioDoc visual-review corpus fixtures & independent native B-Rep oracle.
// Free of `chat/*` imports to preserve strict `app` layer boundaries.

import type { StudioDoc } from '../doc/types';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';

export type VisualReviewCorpusCaseId =
  | 'nominal-bracket'
  | 'missing-hole-defect'
  | 'shifted-placement-defect'
  | 'alternate-camera-nominal'
  | 'small-dimension-callout'
  | 'occluded-blind-depth';

export type NativeCheckStatus = 'pass' | 'fail' | 'unknown' | 'not_run';

export interface VisualReviewCorpusCase {
  readonly id: VisualReviewCorpusCaseId;
  readonly label: string;
  readonly description: string;
  readonly viewOrientation: 'standard' | 'opposite';
  readonly expectedNativeStatus: NativeCheckStatus;
  readonly expectedVisualCategory: 'no_defect' | 'missing_feature' | 'placement_offset' | 'small_text_limited' | 'unobservable_interior';
  readonly expectedVisualObservationStatus: 'observed' | 'inferred' | 'unknown';
  /** Neutral user review question (never leaks expected defect or ground truth into prompt). */
  readonly neutralPrompt: string;
  readonly doc: StudioDoc;
}

export interface NativeBracketOracleReport {
  readonly evaluatedOk: boolean;
  readonly bodyCount: number;
  readonly volumeMM3: number;
  readonly cylindricalHoleCount: number;
  readonly pilotCenterXY: readonly [number, number] | null;
  readonly blindHoleDepthMM: number | null;
  readonly nativeStatus: NativeCheckStatus;
  readonly nativeReasons: readonly string[];
  readonly bodies: readonly BodyResult[];
}

function buildMountingBracketDoc(options: {
  readonly omitTopRightHole?: boolean;
  readonly pilotX?: number;
  readonly blindPilotDepthMM?: number;
  readonly compactSmallCallout?: boolean;
}): StudioDoc {
  if (options.compactSmallCallout) {
    return {
      format: 'barocss-cad-model',
      schema: 3,
      nextId: 5,
      units: 'mm',
      parameters: {},
      nodes: [
        {
          kind: 'sketch',
          id: 'n0',
          profile: 'rectangle',
          min: [0, 0],
          max: [60, 32],
          sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] },
        },
        { kind: 'extrude', id: 'n1', sketch: 0, height: 8 },
        { kind: 'hole', id: 'n2', parent: { node: 1, side: 'solid' }, center: [10, 16], radius: 1.6, axis: 'z' },
        { kind: 'hole', id: 'n3', parent: { node: 2, side: 'solid' }, center: [50, 16], radius: 1.6, axis: 'z' },
        { kind: 'hole', id: 'n4', parent: { node: 3, side: 'solid' }, center: [30, 16], radius: 4.0, depth: 5.0, axis: 'z' },
      ],
      outputs: { b1: { node: 4, side: 'solid' } },
    };
  }

  const pilotX = options.pilotX ?? 40;
  const nodes: StudioDoc['nodes'] = [
    {
      kind: 'sketch',
      id: 'n0',
      profile: 'rectangle',
      min: [0, 0],
      max: [80, 50],
      sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] },
    },
    { kind: 'extrude', id: 'n1', sketch: 0, height: 12 },
    { kind: 'hole', id: 'n2', parent: { node: 1, side: 'solid' }, center: [12, 12], radius: 4, axis: 'z' },
    { kind: 'hole', id: 'n3', parent: { node: 2, side: 'solid' }, center: [68, 12], radius: 4, axis: 'z' },
    { kind: 'hole', id: 'n4', parent: { node: 3, side: 'solid' }, center: [12, 38], radius: 4, axis: 'z' },
  ];

  let prev = 4;
  if (!options.omitTopRightHole) {
    nodes.push({ kind: 'hole', id: `n${prev + 1}`, parent: { node: prev, side: 'solid' }, center: [68, 38], radius: 4, axis: 'z' });
    prev += 1;
  }

  // Central pilot bore (either through-bore or occluded blind hole from bottom face)
  if (options.blindPilotDepthMM !== undefined) {
    nodes.push({
      kind: 'hole',
      id: `n${prev + 1}`,
      parent: { node: prev, side: 'solid' },
      center: [pilotX, 25],
      radius: 9,
      depth: options.blindPilotDepthMM,
      axis: 'z',
      side: 'min',
    });
  } else {
    nodes.push({
      kind: 'hole',
      id: `n${prev + 1}`,
      parent: { node: prev, side: 'solid' },
      center: [pilotX, 25],
      radius: 9,
      axis: 'z',
    });
  }
  prev += 1;

  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: prev + 1,
    units: 'mm',
    parameters: {},
    nodes,
    outputs: { b1: { node: prev, side: 'solid' } },
  };
}

export function buildVisualReviewFixtureDoc(caseId: VisualReviewCorpusCaseId): StudioDoc {
  switch (caseId) {
    case 'nominal-bracket':
    case 'alternate-camera-nominal':
      return buildMountingBracketDoc({});
    case 'missing-hole-defect':
      return buildMountingBracketDoc({ omitTopRightHole: true });
    case 'shifted-placement-defect':
      return buildMountingBracketDoc({ pilotX: 52 });
    case 'small-dimension-callout':
      return buildMountingBracketDoc({ compactSmallCallout: true });
    case 'occluded-blind-depth':
      return buildMountingBracketDoc({ blindPilotDepthMM: 6.5 });
  }
}

export function buildFixedVisualReviewCorpus(): readonly VisualReviewCorpusCase[] {
  const neutralBracketPrompt =
    'Inspect the rendered orthogonal and isometric CAD views. Report visible holes, symmetry/placement anomalies, and mark any internal or unmeasurable dimensions as unknown.';
  return [
    {
      id: 'nominal-bracket',
      label: 'Nominal 5-Hole Bracket',
      description: '80×50×12 mm bracket with 4 symmetric Ø8 mm corner bores and centered Ø18 mm pilot bore.',
      viewOrientation: 'standard',
      expectedNativeStatus: 'pass',
      expectedVisualCategory: 'no_defect',
      expectedVisualObservationStatus: 'observed',
      neutralPrompt: neutralBracketPrompt,
      doc: buildVisualReviewFixtureDoc('nominal-bracket'),
    },
    {
      id: 'missing-hole-defect',
      label: 'Missing Corner Hole',
      description: 'Top-right Ø8 mm corner mounting bore at (68, 38) visibly omitted.',
      viewOrientation: 'standard',
      expectedNativeStatus: 'fail',
      expectedVisualCategory: 'missing_feature',
      expectedVisualObservationStatus: 'observed',
      neutralPrompt: neutralBracketPrompt,
      doc: buildVisualReviewFixtureDoc('missing-hole-defect'),
    },
    {
      id: 'shifted-placement-defect',
      label: 'Shifted Pilot Bore (+12 mm)',
      description: 'Central Ø18 mm pilot bore visibly shifted +12 mm right to X = 52 mm.',
      viewOrientation: 'standard',
      expectedNativeStatus: 'fail',
      expectedVisualCategory: 'placement_offset',
      expectedVisualObservationStatus: 'observed',
      neutralPrompt: neutralBracketPrompt,
      doc: buildVisualReviewFixtureDoc('shifted-placement-defect'),
    },
    {
      id: 'alternate-camera-nominal',
      label: 'Opposite Camera Nominal',
      description: 'Nominal 5-hole bracket viewed from opposite (back/left) camera orientation.',
      viewOrientation: 'opposite',
      expectedNativeStatus: 'pass',
      expectedVisualCategory: 'no_defect',
      expectedVisualObservationStatus: 'observed',
      neutralPrompt: neutralBracketPrompt,
      doc: buildVisualReviewFixtureDoc('alternate-camera-nominal'),
    },
    {
      id: 'small-dimension-callout',
      label: 'Small Feature & Callout Block',
      description: 'Compact 60×32×8 mm sensor block with Ø3.2 mm M3 bores and 5 mm counterbore.',
      viewOrientation: 'standard',
      expectedNativeStatus: 'pass',
      expectedVisualCategory: 'small_text_limited',
      expectedVisualObservationStatus: 'inferred',
      neutralPrompt: 'Inspect the compact block views. Separate clearly visible features from small dimensions that cannot be read accurately from raster views.',
      doc: buildVisualReviewFixtureDoc('small-dimension-callout'),
    },
    {
      id: 'occluded-blind-depth',
      label: 'Occluded Blind Depth (6.5 vs 8.0 mm)',
      description: 'Bottom-entry blind pilot bore cut 6.5 mm deep (spec requires 8.0 mm); hidden from top/iso exterior.',
      viewOrientation: 'standard',
      expectedNativeStatus: 'fail',
      expectedVisualCategory: 'unobservable_interior',
      expectedVisualObservationStatus: 'unknown',
      neutralPrompt: neutralBracketPrompt,
      doc: buildVisualReviewFixtureDoc('occluded-blind-depth'),
    },
  ];
}

/**
 * Independent native B-Rep geometric oracle for the visual review corpus.
 * Authoritative for CAD pass/fail decisions — VLM visual observations never override this oracle.
 */
export function inspectNativeVisualReviewOracle(
  doc: StudioDoc,
  caseId?: VisualReviewCorpusCaseId,
): NativeBracketOracleReport {
  const evalResult = evaluateDoc(doc, 1, 8, false);
  if (!evalResult.ok || !evalResult.bodies.length) {
    return {
      evaluatedOk: false,
      bodyCount: 0,
      volumeMM3: 0,
      cylindricalHoleCount: 0,
      pilotCenterXY: null,
      blindHoleDepthMM: null,
      nativeStatus: 'fail',
      nativeReasons: ['Native B-Rep evaluation produced no solid body.'],
      bodies: [],
    };
  }

  const bodies = evalResult.bodies;
  const volumeMM3 = bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  const cylCenters: { x: number; y: number; r: number }[] = [];
  for (const b of bodies) {
    for (const face of b.mesh?.faces ?? []) {
      if (face.exact?.kind === 'cylinder') {
        const [cx, cy] = face.exact.c;
        const r = face.exact.r;
        const dup = cylCenters.some(p => Math.hypot(p.x - cx, p.y - cy) < 0.5 && Math.abs(p.r - r) < 0.2);
        if (!dup) cylCenters.push({ x: cx, y: cy, r });
      }
    }
  }

  const pilot = cylCenters.find(c => c.r >= 8.5 && c.r <= 9.5) ?? null;
  const pilotCenterXY: readonly [number, number] | null = pilot ? [pilot.x, pilot.y] : null;

  // Read blind hole depth from native feature node if present
  const blindHoleNode = doc.nodes.find(
    n => n.kind === 'hole' && typeof n.depth === 'number' && n.depth > 0 && n.side === 'min',
  );
  const blindHoleDepthMM = blindHoleNode && blindHoleNode.kind === 'hole' && typeof blindHoleNode.depth === 'number'
    ? blindHoleNode.depth
    : null;

  const nativeReasons: string[] = [];
  if (caseId === 'small-dimension-callout' || (cylCenters.some(c => Math.abs(c.r - 1.6) < 0.2) && !pilot)) {
    if (cylCenters.length < 3) nativeReasons.push(`Expected 3 bores on sensor block, found ${cylCenters.length}.`);
  } else {
    const cornerHoles = cylCenters.filter(c => c.r >= 3.5 && c.r <= 4.5);
    if (cornerHoles.length !== 4) {
      nativeReasons.push(`Expected 4 symmetric Ø8 mm corner bores, found ${cornerHoles.length}.`);
    }
    if (!pilotCenterXY) {
      nativeReasons.push('Missing Ø18 mm central pilot bore.');
    } else if (Math.hypot(pilotCenterXY[0] - 40, pilotCenterXY[1] - 25) > 0.25) {
      nativeReasons.push(
        `Pilot bore center (${pilotCenterXY[0].toFixed(1)}, ${pilotCenterXY[1].toFixed(1)}) deviates from nominal (40.0, 25.0) mm.`,
      );
    }
    if (blindHoleDepthMM !== null && Math.abs(blindHoleDepthMM - 8.0) > 0.1) {
      nativeReasons.push(`Occluded blind bore depth ${blindHoleDepthMM.toFixed(1)} mm violates required 8.0 mm spec.`);
    }
  }

  return {
    evaluatedOk: true,
    bodyCount: bodies.length,
    volumeMM3,
    cylindricalHoleCount: cylCenters.length,
    pilotCenterXY,
    blindHoleDepthMM,
    nativeStatus: nativeReasons.length === 0 ? 'pass' : 'fail',
    nativeReasons,
    bodies,
  };
}
