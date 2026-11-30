import { copiedSweepPath } from '../app/sweepPathHistoryEdit';
import type { StudioDoc } from '../engine/doc';
import { bodyKeyFor } from '../engine/ids';
import type { Proposal } from '../engine/schema/proposals';
import { resolveSketchDims } from '../sketch/reopen';
import { digestOf } from '../util/digest';
import { isObj } from '../util/guards';
import { measureRacetrackBore, racetrackExteriorBounds, racetrackFrame } from './racetrackSweepEvidence';

export function racetrackPathProposal(doc: StudioDoc, proposal: Proposal) {
  if (proposal.status !== 'open' || proposal.ops.length !== 1 || doc.nodes.length !== 2 || doc.instances?.length) return;
  const [{ tool, args }] = proposal.ops;
  if (tool !== 'edit_feature' || args?.index !== 1 || typeof args.expectedRevision !== 'string' ||
    !/^[0-9a-f]{16}$/.test(args.expectedRevision) || !isObj(args.values) || Object.keys(args.values).length !== 2) return;
  const { path, pathRevision } = args.values;
  if (typeof path !== 'string' || !path || typeof pathRevision !== 'string' || !/^[0-9a-f]{64}$/.test(pathRevision)) return;

  const [profile, sweep] = doc.nodes;
  if (profile.kind !== 'sketch' || profile.profile !== 'circle' || typeof profile.radius !== 'number' ||
    profile.holes?.length !== 1 || profile.holes[0].length !== 1 || profile.holes[0][0].kind !== 'arc' ||
    sweep.kind !== 'sweep-curve' || sweep.mode !== 'exact' || sweep.sketch !== 0 || !sweep.id) return;
  const original = racetrackFrame(sweep.path);
  if (original) return { revision: digestOf(proposal), path, pathRevision, original,
    body: bodyKeyFor(doc.nodes, 1, 'solid'), feature: sweep.id, outer: profile.radius, profile, sweep };
}

type Edit = NonNullable<ReturnType<typeof racetrackPathProposal>>;
type Frame = NonNullable<ReturnType<typeof racetrackFrame>>;
type Measured = NonNullable<ReturnType<typeof measureRacetrackBore>>;

function boundsAndDimensions(native: Measured, frame: Frame, name: string, exteriorRadius: number) {
  return { pathName: name, straightLengthMM: frame.straightLength, bendRadiusMM: frame.bendRadius, railLengthMM: frame.railLength,
    exteriorBoundsMM: racetrackExteriorBounds(frame, exteriorRadius), exteriorSha256: native.exteriorSha256,
    signedShellVolumeMM3: native.signedShellVolumeMM3, ...native.dimensions };
}

export function reviewedRacetrackPathEvidence(base: StudioDoc, candidate: StudioDoc, edit: Edit) {
  const copy = copiedSweepPath(base, edit.path, true);
  if (!copy || digestOf(copy.path) !== edit.pathRevision || candidate.nodes.length !== 2 ||
    digestOf(candidate.nodes[1]) !== digestOf({ ...edit.sweep, ...copy }) ||
    digestOf([candidate.nodes[0], candidate.outputs, candidate.direct, candidate.parameters]) !==
    digestOf([base.nodes[0], base.outputs, base.direct, base.parameters])) return;
  try {
    const frame = racetrackFrame(copy.path), resolved = resolveSketchDims(edit.profile, base.parameters);
    const hole = resolved.holes?.[0]?.[0];
    if (!frame || hole?.kind !== 'arc') return;
    const [x, y] = hole.start, [cx, cy] = hole.center;
    if (typeof x !== 'number' || typeof y !== 'number' || typeof cx !== 'number' || typeof cy !== 'number') return;
    const radius = Math.hypot(x - cx, y - cy);
    if (!(radius > 0 && radius < edit.outer)) return;
    const before = measureRacetrackBore(base, edit, edit.original, radius);
    const after = measureRacetrackBore(candidate, edit, frame, radius);
    if (!before || !after) return;
    return { brep: after.brep, racetrackPathEdit: { body: edit.body, feature: edit.feature, exteriorRadiusMM: edit.outer,
      source: { path: edit.path, pathRevision: edit.pathRevision }, cavityFaces: after.faces, inspectFaces: after.inspectFaces,
      before: boundsAndDimensions(before, edit.original, edit.sweep.name, edit.outer),
      after: boundsAndDimensions(after, frame, copy.name, edit.outer) } };
  } catch { return; }
}
