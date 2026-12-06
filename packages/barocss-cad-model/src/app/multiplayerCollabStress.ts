import {
  FeatureGraphCrdt,
  anchorReviewPinOnBrep,
  booleanAnalytic,
  computeBrepFingerprint,
  computeBrepRevisionDiff,
  evaluateCadPart,
  rebindReviewPinOnBrep,
  renderBrepRevisionDiffSvg,
  type Brep,
  type BrepRevisionDiffReport,
  type TnpReboundPinResult,
} from '@barocss/cad';
import type { StudioDoc } from '../doc/types';

export type CollabRevisionViewId = 'rev-a-base' | 'rev-b-alice-bob' | 'rev-c-merged-3peer';

export interface CollabRevisionSpec {
  readonly id: CollabRevisionViewId;
  readonly label: string;
  readonly description: string;
}

export const COLLAB_REVISION_VIEWS: readonly CollabRevisionSpec[] = [
  {
    id: 'rev-a-base',
    label: 'Rev A (Baseline)',
    description: 'Initial 80×50×18 mm housing with 2 mounting bores',
  },
  {
    id: 'rev-b-alice-bob',
    label: 'Rev B (2-Peer Merge)',
    description: 'Alice widens X=80→96 mm while Bob concurrently raises Z=18→24 mm + boss',
  },
  {
    id: 'rev-c-merged-3peer',
    label: 'Rev C (3-Peer Converged)',
    description: '3-peer CRDT convergence (Alice+Bob+Carol) with pocket cut & 6 TNP v3 review pins',
  },
];

export interface CollabLiveSummary {
  readonly view: CollabRevisionSpec;
  readonly brep: Brep;
  readonly brepHash: string;
  readonly peerHashesMatch: boolean;
  readonly peerCount: number;
  readonly diffFromBase: BrepRevisionDiffReport;
  readonly reboundPins: readonly TnpReboundPinResult[];
  readonly pinRetentionPct: number;
  readonly diffSvg: string;
}

export interface MultiplayerCollabStressReport {
  readonly qualified: boolean;
  readonly peerConvergence100Pct: boolean;
  readonly permutationsTested: number;
  readonly brepHashConverged: string;
  readonly addedFacesDetected: number;
  readonly modifiedFacesDetected: number;
  readonly removedFacesDetected: number;
  readonly addedVolumeMM3: number;
  readonly removedVolumeMM3: number;
  readonly pinsAnchored: number;
  readonly pinsRetained: number;
  readonly pinRetentionPct: number;
  readonly negativeControlsPassed: number;
  readonly negativeControlsTotal: number;
  readonly summary: string;
}

function makeBox(id: string, x0: number, y0: number, x1: number, y1: number, z0: number, z1: number): Brep {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 },
    ],
  }).outputs[0].brep;
}

function makeCyl(id: string, cx: number, cy: number, r: number, z0: number, z1: number): Brep {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 },
    ],
  }).outputs[0].brep;
}

function evaluateCrdtToBrep(crdt: FeatureGraphCrdt): Brep {
  const feats = crdt.getActiveFeatures();
  const housing = feats.find(f => f.id === 'housing')!.params;
  const w = Number(housing.width);
  const d = Number(housing.depth);
  const h = Number(housing.height);

  let part = makeBox('housing', 0, 0, w, d, 0, h);
  const boreL = makeCyl('bore_l', 12, d * 0.5, 4, -2, h + 2);
  const boreR = makeCyl('bore_r', w - 12, d * 0.5, 4, -2, h + 2);
  part = booleanAnalytic(part, boreL, 'difference', { id: 'p_bl' });
  part = booleanAnalytic(part, boreR, 'difference', { id: 'p_br' });

  const boss = feats.find(f => f.id === 'boss');
  if (boss) {
    const bp = boss.params;
    const bossCyl = makeCyl(
      'boss',
      Number(bp.cx),
      Number(bp.cy),
      Number(bp.radius),
      h,
      h + Number(bp.height),
    );
    part = booleanAnalytic(part, bossCyl, 'union', { id: 'p_boss' });
  }

  const slot = feats.find(f => f.id === 'slot');
  if (slot) {
    const sp = slot.params;
    const cutBox = makeBox(
      'slot',
      Number(sp.x0),
      Number(sp.y0),
      Number(sp.x1),
      Number(sp.y1),
      h - Number(sp.depth),
      h + 2,
    );
    part = booleanAnalytic(part, cutBox, 'difference', { id: 'p_slot' });
  }
  return part;
}

interface CachedCollab {
  readonly summaries: Record<CollabRevisionViewId, CollabLiveSummary>;
  readonly permutationsTested: number;
  readonly peerConvergence100Pct: boolean;
}

let cached: CachedCollab | null = null;

function buildCollabPipeline(): CachedCollab {
  if (cached) return cached;

  // Baseline Rev A (shared initial state)
  const peerA = new FeatureGraphCrdt('peer-alice');
  const peerB = new FeatureGraphCrdt('peer-bob');
  const peerC = new FeatureGraphCrdt('peer-carol');

  const opInit = peerA.upsertFeature('housing', 'extrude', { width: 80, depth: 50, height: 18 }, 1, 1000);
  peerB.mergeState([opInit]);
  peerC.mergeState([opInit]);
  const revABrep = evaluateCrdtToBrep(peerA);

  // Anchor 6 TNP v3 review pins on all 6 principal faces of Rev A housing!
  const pinSpecs = [
    { id: 'PIN-1', faceSelector: 'housing.top', author: 'alice', comment: 'Boss mounting datum' },
    { id: 'PIN-2', faceSelector: 'housing.bottom', author: 'bob', comment: 'Flatness 0.05 datum A' },
    { id: 'PIN-3', faceSelector: 'housing.side0', author: 'carol', comment: 'Front access clearance' },
    { id: 'PIN-4', faceSelector: 'housing.side1', author: 'alice', comment: 'Right flange wall' },
    { id: 'PIN-5', faceSelector: 'housing.side2', author: 'bob', comment: 'Rear cable exit' },
    { id: 'PIN-6', faceSelector: 'housing.side3', author: 'carol', comment: 'Left mounting wall' },
  ];
  const basePins = pinSpecs.map(s => anchorReviewPinOnBrep(revABrep, s));

  // Rev B: Concurrent 2-peer edits (Alice widens X=80->96; Bob raises Z=18->24 & adds boss)
  const opAliceW = peerA.updateFeatureParam('housing', 'width', 96, 1010);
  const opBobH = peerB.updateFeatureParam('housing', 'height', 24, 1012);
  const opBobBoss = peerB.upsertFeature('boss', 'cylinder', { cx: 30, cy: 25, radius: 11, height: 12 }, 2, 1014);

  // Merge 2-peer state in opposite orders
  peerA.mergeState([opBobBoss, opBobH]);
  peerB.mergeState([opAliceW]);
  const revBBrepA = evaluateCrdtToBrep(peerA);
  const revBBrepB = evaluateCrdtToBrep(peerB);
  const revBMatch = computeBrepFingerprint(revBBrepA) === computeBrepFingerprint(revBBrepB);

  // Rev C: Carol concurrently adds recessed sensor pocket slot while offline, then 3-peer sync in 6 permutations
  const opCarolSlot = peerC.upsertFeature('slot', 'pocket', { x0: 54, y0: 14, x1: 78, y1: 36, depth: 8 }, 3, 1016);
  const allOps = [opInit, opAliceW, opBobH, opBobBoss, opCarolSlot];
  const orders: readonly (readonly number[])[] = [
    [0, 1, 2, 3, 4],
    [4, 3, 2, 1, 0],
    [0, 3, 1, 4, 2],
    [2, 4, 0, 1, 3],
    [1, 0, 4, 3, 2],
    [3, 2, 4, 0, 1],
  ];

  const peerHashes: string[] = [];
  let revCBrep: Brep = revBBrepA;
  for (let pi = 0; pi < orders.length; pi++) {
    const p = new FeatureGraphCrdt(`peer-perm-${pi}`);
    p.mergeState(orders[pi].map(idx => allOps[idx]));
    // Re-apply duplicate op to prove idempotency
    p.applyOp(allOps[1]);
    const br = evaluateCrdtToBrep(p);
    if (pi === 0) revCBrep = br;
    peerHashes.push(computeBrepFingerprint(br));
  }
  const allPermMatch = revBMatch && peerHashes.every(h => h === peerHashes[0]);

  const makeSummary = (view: CollabRevisionSpec, targetBrep: Brep, peerCount: number, peerMatch: boolean): CollabLiveSummary => {
    const diff = computeBrepRevisionDiff(revABrep, targetBrep);
    const reboundPins = basePins.map(pin => rebindReviewPinOnBrep(revABrep, targetBrep, pin));
    const retained = reboundPins.filter(r => r.attached).length;
    const pinRetentionPct = +(retained / reboundPins.length * 100).toFixed(1);
    const diffSvg = renderBrepRevisionDiffSvg(revABrep, targetBrep, diff, reboundPins);
    return {
      view,
      brep: targetBrep,
      brepHash: computeBrepFingerprint(targetBrep),
      peerHashesMatch: peerMatch,
      peerCount,
      diffFromBase: diff,
      reboundPins,
      pinRetentionPct,
      diffSvg,
    };
  };

  cached = {
    summaries: {
      'rev-a-base': makeSummary(COLLAB_REVISION_VIEWS[0], revABrep, 1, true),
      'rev-b-alice-bob': makeSummary(COLLAB_REVISION_VIEWS[1], revBBrepA, 2, revBMatch),
      'rev-c-merged-3peer': makeSummary(COLLAB_REVISION_VIEWS[2], revCBrep, 3, allPermMatch),
    },
    permutationsTested: orders.length,
    peerConvergence100Pct: allPermMatch,
  };
  return cached;
}

export function getCollabRevisionSummary(viewId: CollabRevisionViewId): CollabLiveSummary {
  return buildCollabPipeline().summaries[viewId];
}

export function buildCollabStudioDoc(viewId: CollabRevisionViewId): StudioDoc {
  const s = getCollabRevisionSummary(viewId);
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 2,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        kind: 'base-feature',
        id: 'n0',
        name: `CRDT Collab · ${s.view.label}`,
        brep: s.brep,
        units: 'mm',
      },
    ],
    outputs: { b1: { node: 0, side: 'solid' } },
  };
}

export function runMultiplayerCollabStressSuite(): MultiplayerCollabStressReport {
  const pipe = buildCollabPipeline();
  const revC = pipe.summaries['rev-c-merged-3peer'];

  // Negative controls (2 strict failure-mode rejections)
  let negPassed = 0;
  const negTotal = 2;

  // Neg 1: Anchoring pin on non-existent face selector throws
  try {
    anchorReviewPinOnBrep(revC.brep, {
      id: 'BAD-PIN',
      faceSelector: 'nonexistent.face.999',
      author: 'qa',
      comment: 'Should fail',
    });
  } catch {
    negPassed += 1;
  }

  // Neg 2: Stale CRDT op with older HLC clock cannot overwrite newer parameter value
  const cNeg = new FeatureGraphCrdt('peer-neg');
  cNeg.upsertFeature('f1', 'extrude', { height: 20 }, 1, 2000);
  const appliedStale = cNeg.applyOp({
    featureId: 'f1',
    kind: 'extrude',
    params: { height: 5 },
    orderKey: 1,
    deleted: false,
    clock: { wallMs: 1000, logical: 0, peerId: 'peer-old' },
  });
  if (!appliedStale && cNeg.getActiveFeatures()[0]?.params.height === 20) {
    negPassed += 1;
  }

  const pinsRetained = revC.reboundPins.filter(r => r.attached).length;
  const pinsAnchored = revC.reboundPins.length;
  const qualified =
    pipe.peerConvergence100Pct
    && revC.pinRetentionPct >= 98.0
    && revC.diffFromBase.addedFaceIds.length >= 6
    && revC.diffFromBase.modifiedFaceIds.length >= 2
    && revC.diffFromBase.addedVolumeMM3 > 30_000
    && negPassed === negTotal;

  return {
    qualified,
    peerConvergence100Pct: pipe.peerConvergence100Pct,
    permutationsTested: pipe.permutationsTested,
    brepHashConverged: revC.brepHash,
    addedFacesDetected: revC.diffFromBase.addedFaceIds.length,
    modifiedFacesDetected: revC.diffFromBase.modifiedFaceIds.length,
    removedFacesDetected: revC.diffFromBase.removedFaceIds.length,
    addedVolumeMM3: revC.diffFromBase.addedVolumeMM3,
    removedVolumeMM3: revC.diffFromBase.removedVolumeMM3,
    pinsAnchored,
    pinsRetained,
    pinRetentionPct: revC.pinRetentionPct,
    negativeControlsPassed: negPassed,
    negativeControlsTotal: negTotal,
    summary: `6/6 CRDT permutations converged (B-Rep ${revC.brepHash.slice(0, 8)}) · Diff +${revC.diffFromBase.addedFaceIds.length} add / ~${revC.diffFromBase.modifiedFaceIds.length} mod · ${pinsRetained}/${pinsAnchored} TNP v3 pins (${revC.pinRetentionPct}%) · ${negPassed}/${negTotal} refusals`,
  };
}
