import { racetrackPathPattern } from '../app/profileCommands';
import { isPlainDimRef, type StudioDoc } from '../doc/types';
import { bodyKeyFor } from '../doc/ids';
import type { Proposal } from '../engine/schema/proposals';
import { digestOf } from '../util/digest';
import { isObj } from '../util/guards';
import { measureRacetrackBore, racetrackFrame } from './racetrackSweepEvidence';

/** Admit a single parameter bound to one concentric circular hole in the original Sweep sketch. */
export function racetrackBoreProposal(doc: StudioDoc, proposal: Proposal) {
  if (proposal.status !== 'open' || proposal.ops.length !== 1 || doc.nodes.length !== 2 || doc.instances?.length) return;
  const [{ tool, args }] = proposal.ops;
  if (tool !== 'set_parameters' || !isObj(args) || Object.keys(args).join() !== 'set' || !isObj(args.set)) return;
  const keys = Object.keys(args.set);
  if (keys.length !== 1) return;
  const [parameter] = keys, value = args.set[parameter], prior = doc.parameters[parameter];
  if (!Object.hasOwn(doc.parameters, parameter) || typeof value !== 'number' || !Number.isFinite(value) || value === prior) return;

  const [sketch, sweep] = doc.nodes, body = bodyKeyFor(doc.nodes, 1, 'solid');
  if (Object.keys(doc.outputs).length !== 1 || doc.outputs[body]?.node !== 1 || doc.outputs[body]?.side !== 'solid' ||
    sketch.kind !== 'sketch' || sketch.profile !== 'circle' || sketch.plane || sketch.on || sketch.outline ||
    sketch.holeOutlines?.length || sketch.regions?.length || sketch.association || sketch.pocketFloor ||
    sketch.suppressed || sketch.held !== undefined || sweep.kind !== 'sweep-curve' || sweep.sketch !== 0 ||
    sweep.mode !== 'exact' || !sweep.id || sweep.suppressed || sweep.held !== undefined || !racetrackPathPattern(sweep.path)) return;
  const hole = sketch.holes?.[0]?.[0];
  if (sketch.holes?.length !== 1 || sketch.holes[0].length !== 1 || hole?.kind !== 'arc' ||
    typeof sketch.radius !== 'number' || sketch.center.some((coordinate, i) =>
      typeof coordinate !== 'number' || coordinate !== hole.center[i])) return;
  const [x, y] = hole.start;
  const axis = isPlainDimRef(x) && x.parameter === parameter && y === hole.center[1] ? 0
    : isPlainDimRef(y) && y.parameter === parameter && x === hole.center[0] ? 1 : undefined;
  if (axis === undefined) return;
  const center = hole.center[axis];
  if (typeof center !== 'number') return;
  const before = Math.abs(prior - center), after = Math.abs(value - center), outer = sketch.radius;
  if (!(before > 0 && after > 0 && before < outer && after < outer) || before === after) return;

  const frame = racetrackFrame(sweep.path);
  if (frame) return { revision: digestOf(proposal), body, feature: sweep.id, parameter, value, before, after, outer, frame };
}

type Edit = NonNullable<ReturnType<typeof racetrackBoreProposal>>;

export function reviewedRacetrackBoreEvidence(base: StudioDoc, candidate: StudioDoc, edit: Edit) {
  if (digestOf([candidate.nodes, candidate.outputs, candidate.direct]) !== digestOf([base.nodes, base.outputs, base.direct]) ||
    digestOf(candidate.parameters) !== digestOf({ ...base.parameters, [edit.parameter]: edit.value })) return;
  try {
    const original = measureRacetrackBore(base, edit, edit.frame, edit.before);
    const revised = measureRacetrackBore(candidate, edit, edit.frame, edit.after);
    if (!original || !revised || original.exteriorSha256 !== revised.exteriorSha256) return;
    return { brep: revised.brep, racetrackBoreEdit: { body: edit.body, feature: edit.feature,
      parameter: { name: edit.parameter, before: base.parameters[edit.parameter], after: edit.value },
      exteriorSha256: revised.exteriorSha256, exteriorRadiusMM: edit.outer, railLengthMM: edit.frame.railLength,
      cavityFaces: revised.faces, inspectFaces: revised.inspectFaces, before: original.dimensions, after: revised.dimensions } };
  } catch { return; }
}
