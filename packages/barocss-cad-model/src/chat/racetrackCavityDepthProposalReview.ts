import { CadNumericPolicy } from '@barocss/cad';
import { pairedRacetrackCavityDepthField, pairedRacetrackCavityDepthKey } from '../app/rectangularSweepCavityEdit';
import type { StudioDoc } from '../engine/doc';
import { bodyKeyFor } from '../engine/ids';
import type { Proposal } from '../engine/schema/proposals';
import { digestOf } from '../util/digest';
import { isObj } from '../util/guards';
import { revisionContent, revisionOf } from '../util/revision';
import { measurePairedRacetrackCavity } from './racetrackPairedCavityEvidence';
import { racetrackFrame } from './racetrackSweepEvidence';

const content = (doc: StudioDoc) => [revisionContent(doc), doc.direct];
const bindings = new WeakMap<object, { base: string; edit: string; proposal: Proposal }>();

export function racetrackCavityDepthProposal(doc: StudioDoc, proposal: Proposal) {
  if (proposal.status !== 'open' || proposal.ops.length !== 1 || doc.nodes.length !== 2 || doc.instances?.length) return;
  const [{ tool, args }] = proposal.ops;
  if (tool !== 'edit_feature' || !isObj(args) || Object.keys(args).sort().join(',') !== 'expectedRevision,index,values'
    || args.index !== 1 || args.expectedRevision !== revisionOf(doc) || !isObj(args.values)
    || Object.keys(args.values).join() !== pairedRacetrackCavityDepthKey) return;
  const depth = args.values[pairedRacetrackCavityDepthKey];
  if (typeof depth !== 'number' || !Number.isFinite(depth) || depth <= 0) return;
  const field = pairedRacetrackCavityDepthField(doc.nodes, 1), [profile, sweep] = doc.nodes;
  if (field?.kind !== 'number' || profile.kind !== 'sketch' || profile.profile !== 'rectangle'
    || sweep.kind !== 'sweep-curve' || sweep.sketch !== 0 || !sweep.id) return;
  const body = bodyKeyFor(doc.nodes, 1, 'solid'), frame = racetrackFrame(sweep.path), before = field.get(doc.nodes);
  if (Object.keys(doc.outputs).length !== 1 || doc.outputs[body]?.node !== 1 || doc.outputs[body].side !== 'solid'
    || !frame || !Number.isFinite(before) || before === depth) return;
  const nodes = field.set(doc.nodes, depth);
  if (field.get(nodes) === before) return;
  const edit = { revision: digestOf(proposal), body, feature: sweep.id, frame, profile, before, depth, nodes };
  bindings.set(edit, { base: digestOf(content(doc)), edit: digestOf(edit), proposal });
  return edit;
}

type Edit = NonNullable<ReturnType<typeof racetrackCavityDepthProposal>>;

export function reviewedRacetrackCavityDepthEvidence(base: StudioDoc, candidate: StudioDoc, edit: Edit) {
  const binding = bindings.get(edit);
  if (!binding || binding.base !== digestOf(content(base)) || binding.edit !== digestOf(edit) || digestOf(binding.proposal) !== edit.revision
    || digestOf(content(candidate)) !== digestOf(content({ ...base, nodes: edit.nodes }))) return;
  try {
    const profile = candidate.nodes[0];
    if (profile.kind !== 'sketch' || profile.profile !== 'rectangle') return;
    const before = measurePairedRacetrackCavity(base, edit.body, edit.feature, edit.frame, edit.profile);
    const after = measurePairedRacetrackCavity(candidate, edit.body, edit.feature, edit.frame, profile);
    if (!before || !after || before.exteriorSha256 !== after.exteriorSha256 || before.firstCavitySha256 !== after.firstCavitySha256) return;
    const near = (a: number, b: number) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= CadNumericPolicy.linearTolerance;
    const original = before.dimensions, revised = after.dimensions;
    if (!near(original.cavityDepthMM, edit.before) || !near(revised.cavityDepthMM, edit.depth)
      || original.firstAxialIntervalMM.some((v, i) => !near(v, revised.firstAxialIntervalMM[i]))) return;
    const firstBelow = original.firstAxialIntervalMM[1] < original.secondAxialIntervalMM[0];
    const fixed = firstBelow ? 1 : 0, moving = 1 - fixed;
    const fixedFaces = (measurement: typeof before) => measurement.axialWalls[fixed].map(name => measurement.brep.faces.find(face => face.name === name));
    if (!near(original.secondAxialIntervalMM[fixed], revised.secondAxialIntervalMM[fixed])
      || near(original.secondAxialIntervalMM[moving], revised.secondAxialIntervalMM[moving])
      || !near(revised.axialWebMM - original.axialWebMM, edit.before - edit.depth)
      || digestOf(fixedFaces(before)) !== digestOf(fixedFaces(after)) || after.axialWalls[moving].length !== 4) return;
    return { brep: after.brep, racetrackCavityDepthEdit: { body: edit.body, feature: edit.feature,
      exteriorSha256: after.exteriorSha256, firstCavitySha256: after.firstCavitySha256, exteriorBoundsMM: after.exteriorBoundsMM,
      railLengthMM: edit.frame.railLength, maximumGapMM: Math.max(before.maximumGapMM, after.maximumGapMM),
      cavityFaces: after.cavityFaces, inspectFaces: after.inspectFaces, movedWallFaces: after.axialWalls[moving],
      before: original, after: revised } };
  } catch { return; }
}
