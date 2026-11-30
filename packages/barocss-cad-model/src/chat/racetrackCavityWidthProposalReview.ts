import { CadNumericPolicy } from '@barocss/cad';
import { rectangularSweepCavityWidthField, rectangularSweepCavityWidthKey } from '../app/rectangularSweepCavityEdit';
import type { StudioDoc } from '../engine/doc';
import { bodyKeyFor } from '../engine/ids';
import type { Proposal } from '../engine/schema/proposals';
import { digestOf } from '../util/digest';
import { isObj } from '../util/guards';
import { revisionContent } from '../util/revision';
import { measureRectangularRacetrackCavity } from './racetrackRectangularCavityEvidence';
import { racetrackFrame } from './racetrackSweepEvidence';

export function racetrackCavityWidthProposal(doc: StudioDoc, proposal: Proposal) {
  if (proposal.status !== 'open' || proposal.ops.length !== 1 || doc.nodes.length !== 2 || doc.instances?.length) return;
  const [{ tool, args }] = proposal.ops;
  if (tool !== 'edit_feature' || args?.index !== 1 || typeof args.expectedRevision !== 'string' ||
    !/^[0-9a-f]{16}$/.test(args.expectedRevision) || !isObj(args.values) || Object.keys(args.values).length !== 1) return;
  const width = args.values[rectangularSweepCavityWidthKey];
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) return;
  const field = rectangularSweepCavityWidthField(doc.nodes, 1), [profile, sweep] = doc.nodes;
  if (field?.kind !== 'number' || sweep.kind !== 'sweep-curve' || sweep.sketch !== 0 || !sweep.id ||
    profile.kind !== 'sketch' || profile.profile !== 'rectangle' || profile.suppressed || profile.held) return;
  const body = bodyKeyFor(doc.nodes, 1, 'solid'), frame = racetrackFrame(sweep.path), before = field.get(doc.nodes);
  if (Object.keys(doc.outputs).length === 1 && doc.outputs[body]?.node === 1 && doc.outputs[body].side === 'solid' &&
    frame && Number.isFinite(before) && before !== width)
    return { revision: digestOf(proposal), body, feature: sweep.id, frame, profile, before, width, nodes: field.set(doc.nodes, width) };
}

type Edit = NonNullable<ReturnType<typeof racetrackCavityWidthProposal>>;
const content = (doc: StudioDoc) => [revisionContent(doc), doc.direct];

export function reviewedRacetrackCavityWidthEvidence(base: StudioDoc, candidate: StudioDoc, edit: Edit) {
  if (digestOf(content(candidate)) !== digestOf(content({ ...base, nodes: edit.nodes }))) return;
  try {
    const before = measureRectangularRacetrackCavity(base, edit.body, edit.feature, edit.frame, edit.profile);
    const after = measureRectangularRacetrackCavity(candidate, edit.body, edit.feature, edit.frame, edit.profile);
    if (!before || !after || before.exteriorSha256 !== after.exteriorSha256) return;
    const [x0, y0, x1, y1] = [...edit.profile.min, ...edit.profile.max].map(Number);
    const y = edit.profile.holes![0].map(segment => Number(segment.start[1]));
    const { dimensions: original } = before, { dimensions: revised } = after;
    const near = (a: number, b: number) => Math.abs(a - b) <= CadNumericPolicy.linearTolerance;
    if (!near(original.outerWidthMM, x1 - x0) || !near(original.outerDepthMM, y1 - y0) ||
      !near(original.cavityWidthMM, edit.before) || !near(revised.cavityWidthMM, edit.width) ||
      !near(original.cavityDepthMM, Math.max(...y) - Math.min(...y)) || !near(original.cavityDepthMM, revised.cavityDepthMM)) return;
    return { brep: after.brep, racetrackCavityWidthEdit: { body: edit.body, feature: edit.feature,
      exteriorSha256: after.exteriorSha256, exteriorBoundsMM: after.exteriorBoundsMM, railLengthMM: edit.frame.railLength,
      maximumGapMM: Math.max(before.maximumGapMM, after.maximumGapMM), cavityFaces: after.cavityFaces,
      inspectFaces: after.inspectFaces, before: before.dimensions, after: after.dimensions } };
  } catch { return; }
}
