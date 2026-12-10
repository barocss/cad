import {
  anchorReviewPinOnBrep,
  computeBrepFingerprint,
  computeBrepRevisionDiff,
  rebindReviewPinOnBrep,
  renderBrepRevisionDiffSvg,
  type Brep,
  type BrepRevisionDiffReport,
  type TnpAnchoredReviewPin,
  type TnpReboundPinResult,
} from '@barocss/cad';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export type RevDiffScenarioId = 'boss-added' | 'pocket-cut' | 'height-bump';

export interface RevDiffScenario {
  readonly id: RevDiffScenarioId;
  readonly label: string;
  readonly summary: string;
  readonly revAH: number;
  readonly revBH: number;
  readonly reliefMode: 'emboss' | 'engrave';
  readonly reliefDepth: number;
}

export interface CapturedBaseline {
  readonly label: string;
  readonly brep: Brep;
  readonly fingerprint: string;
  readonly pins: readonly TnpAnchoredReviewPin[];
}

export interface BrepRevDiffEvalResult {
  readonly diff: BrepRevisionDiffReport;
  readonly revAFingerprint: string;
  readonly revBFingerprint: string;
  readonly reboundPins: readonly TnpReboundPinResult[];
  readonly pinsResolved: number;
  readonly svg: string;
}

export const REV_DIFF_SCENARIOS: readonly RevDiffScenario[] = [
  {
    id: 'boss-added',
    label: 'Block Rev A → Rev B (+Emboss Boss)',
    summary: 'Adds +3 mm raised boss on top face; verifies added faces & TNP pin survival',
    revAH: 10,
    revBH: 10,
    reliefMode: 'emboss',
    reliefDepth: 3,
  },
  {
    id: 'pocket-cut',
    label: 'Plate Rev A → Rev B (−Engrave Pocket)',
    summary: 'Engraves −3 mm rectangular pocket into top face; verifies volume loss & face split',
    revAH: 12,
    revBH: 12,
    reliefMode: 'engrave',
    reliefDepth: 3,
  },
  {
    id: 'height-bump',
    label: 'Slab Rev A (10 mm) → Rev B (15 mm + Boss)',
    summary: 'Extrusion height increase + top boss; tracks centroid shift & TNP pin displacement',
    revAH: 10,
    revBH: 15,
    reliefMode: 'emboss',
    reliefDepth: 2.5,
  },
];

const XY_ORIGIN: readonly [number, number, number] = [0, 0, 0];
const Z_NORMAL: readonly [number, number, number] = [0, 0, 1];
const X_AXIS: readonly [number, number, number] = [1, 0, 0];

export function getRevDiffScenario(id: RevDiffScenarioId): RevDiffScenario {
  return REV_DIFF_SCENARIOS.find((s) => s.id === id) ?? REV_DIFF_SCENARIOS[0];
}

function buildSlabDoc(heightMM: number, relief?: { readonly mode: 'emboss' | 'engrave'; readonly depth: number }): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    plane: {
      origin: [...XY_ORIGIN],
      normal: [...Z_NORMAL],
      xAxis: [...X_AXIS],
    },
    min: [0, 0],
    max: [40, 30],
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 0,
    height: heightMM,
  });
  if (relief) {
    doc = withNode(doc, {
      kind: 'rectangular-relief',
      parent: { node: 1, side: 'solid' },
      min: [10, 10],
      max: [30, 20],
      depth: relief.depth,
      mode: relief.mode,
    });
  }
  return doc;
}

export function buildScenarioDocs(id: RevDiffScenarioId): {
  readonly revADoc: StudioDoc;
  readonly revBDoc: StudioDoc;
} {
  const sc = getRevDiffScenario(id);
  return {
    revADoc: buildSlabDoc(sc.revAH),
    revBDoc: buildSlabDoc(sc.revBH, { mode: sc.reliefMode, depth: sc.reliefDepth }),
  };
}

export function extractPrimaryBrep(doc: StudioDoc): Brep | null {
  try {
    const snap = snapshotOf(doc);
    const first = Object.values(snap.outputs)[0];
    return first?.brep ?? null;
  } catch {
    return null;
  }
}

export function captureBaselineFromBrep(brep: Brep, label: string): CapturedBaseline {
  const fingerprint = computeBrepFingerprint(brep);
  const pins: TnpAnchoredReviewPin[] = [];
  const candidateFaces = brep.faces.slice(0, 2);
  candidateFaces.forEach((face, idx) => {
    try {
      pins.push(
        anchorReviewPinOnBrep(brep, {
          id: `pin_${idx + 1}`,
          faceSelector: face.name ?? face.id,
          author: 'Reviewer',
          comment: idx === 0 ? 'Datum A flatness check' : 'Side clearance check',
          timestampMs: 1_700_000_000_000 + idx * 1000,
        }),
      );
    } catch {
      // Skip non-signable face
    }
  });
  return { label, brep, fingerprint, pins };
}

export function compareBaselineToBrep(
  baseline: CapturedBaseline,
  afterBrep: Brep,
): BrepRevDiffEvalResult {
  const diff = computeBrepRevisionDiff(baseline.brep, afterBrep);
  const reboundPins = baseline.pins.map((p) =>
    rebindReviewPinOnBrep(baseline.brep, afterBrep, p),
  );
  const pinsResolved = reboundPins.filter((r) => r.attached).length;
  const svg = renderBrepRevisionDiffSvg(baseline.brep, afterBrep, diff, reboundPins);
  return {
    diff,
    revAFingerprint: baseline.fingerprint,
    revBFingerprint: computeBrepFingerprint(afterBrep),
    reboundPins,
    pinsResolved,
    svg,
  };
}

export function evaluateRevDiffScenario(id: RevDiffScenarioId): {
  readonly revADoc: StudioDoc;
  readonly revBDoc: StudioDoc;
  readonly result: BrepRevDiffEvalResult;
} {
  const { revADoc, revBDoc } = buildScenarioDocs(id);
  const brepA = extractPrimaryBrep(revADoc);
  const brepB = extractPrimaryBrep(revBDoc);
  if (!brepA || !brepB) {
    throw new Error('Failed to evaluate revision scenario B-Reps.');
  }
  const baseline = captureBaselineFromBrep(brepA, `${id}:RevA`);
  const result = compareBaselineToBrep(baseline, brepB);
  return { revADoc, revBDoc, result };
}
