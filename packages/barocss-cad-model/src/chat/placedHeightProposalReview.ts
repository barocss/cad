import { brepMassProperties, checkBrep, faceGeometry, transformBrep } from '@barocss/cad';
import { placedBase } from '../engine/placedDoc';
import type { PartInstance, StudioDoc } from '../doc/types';
import { partBreps } from '../engine/evaluate';
import { placementOf, type Mat3 } from '../engine/placement';
import type { Proposal } from '../engine/schema/proposals';
import { taskTarget, type TaskShape, type TaskValue } from '../team/taskPlan';
import { digestOf } from '../util/digest';
import { isObj } from '../util/guards';
import { proposalRevisionOf } from './proposals';
import { isCurrentRequirement, requirementEvidenceOf } from './requirementEvidence';
import type { Evaluate } from './toolKit';

interface TaskTarget {
  instance: PartInstance;
  index: number;
  shape: TaskShape;
  height: number;
  value: TaskValue;
  body: string;
  holeFace?: string;
  heightParameter?: string;
}
type Plate = TaskTarget;
function plateOf(doc: StudioDoc, occurrence: PartInstance): Plate | undefined {
  const part = occurrence.doc;
  const feature = part.nodes[1]?.id;
  if (!feature || part.nodes.length !== 2 || !occurrence.id || occurrence.id.includes('/')
    || part.configurations && Object.keys(part.configurations).length || part.variability) return;
  const target = taskTarget(doc, { occurrence: occurrence.id, feature });
  if (!('error' in target) && !target.shape.circle) return target;
}

/** A change to one height parameter in an assembly of independently placed rectangular extrusions. */
export function placedHeightProposal(doc: StudioDoc, proposal: Proposal) {
  const [op] = proposal.ops;
  if (proposal.status !== 'open' || proposal.ops.length !== 1 || op.tool !== 'set_parameters'
    || !proposal.risk.approval.includes('assembly') || !doc.instances?.length || doc.nodes.length
    || doc.direct || doc.mates?.length || doc.instancePatterns?.length || doc.assemblyCuts?.length || doc.robot) return;
  const args = op.args;
  if (!isObj(args) || Object.keys(args).sort().join(',') !== 'part,set' || typeof args.part !== 'string' || !isObj(args.set)) return;
  const entries = Object.entries(args.set);
  if (entries.length !== 1) return;
  const [[parameter, height]] = entries;
  if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) return;
  const plates = doc.instances.flatMap(instance => {
    const plate = plateOf(doc, instance);
    return plate ? [plate] : [];
  });
  if (plates.length !== doc.instances.length) return;
  const plate = plates.find(plate => plate.instance.id === args.part);
  if (plate?.heightParameter === parameter && plate.height !== height)
    return { plates, plate, parameter, height, revision: proposalRevisionOf(proposal) };
}

type HeightEdit = NonNullable<ReturnType<typeof placedHeightProposal>>;
const close = (actual: number, expected: number) => Math.abs(actual - expected) <= 1e-8 * Math.max(1, Math.abs(expected));

function readPlate(doc: StudioDoc, plate: Plate, height: number) {
  const { instance, shape: { minX, minY, width, depth } } = plate;
  const components = partBreps(placedBase(instance, doc));
  const [component] = components;
  if (components.length !== 1 || component.key !== plate.body) return;
  const { m, t } = placementOf(instance);
  const world = transformBrep(component.brep, { matrix: m as Mat3, offset: t });
  const report = checkBrep(world, { strict: true });
  if (!report.valid || report.counts.bodies !== 1 || report.counts.shells !== 1 || report.counts.faces !== 6
    || report.counts.vertices !== 8 || !world.shells[0].closed || report.topology[0]?.genus !== 0
    || world.faces.some(face => !face.name || faceGeometry(face).kind !== 'plane')) return;
  const volumeMm3 = brepMassProperties(world, 1).volume;
  if (!close(volumeMm3, width * depth * height)) return;
  const min = [minX + t[0], minY + t[1], t[2]], max = [minX + width + t[0], minY + depth + t[1], height + t[2]];
  const boundsMm = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  const corners = new Set<number>();
  for (const vertex of world.vertices) {
    let corner = 0;
    for (let axis = 0; axis < 3; axis++) {
      const lo = close(vertex.point[axis], min[axis]), hi = close(vertex.point[axis], max[axis]);
      if (lo === hi) return;
      if (hi) corner |= 1 << axis;
      boundsMm.min[axis] = Math.min(boundsMm.min[axis], vertex.point[axis]);
      boundsMm.max[axis] = Math.max(boundsMm.max[axis], vertex.point[axis]);
    }
    corners.add(corner);
  }
  if (corners.size !== 8) return;
  const key = `${instance.id}/${component.key}`;
  const brep = { ...world, faces: world.faces.map(face => ({ ...face, name: `${instance.id}/${face.name}` })) };
  return { key, brep, measurement: { heightMm: boundsMm.max[2] - boundsMm.min[2], volumeMm3, boundsMm, bodySha256: digestOf(brep) } };
}

export async function readPlacedHeightReview(base: StudioDoc, candidate: StudioDoc, edit: HeightEdit, evaluate: Evaluate) {
  const occurrence = edit.plate.instance.id;
  const derived = {
    ...base,
    instances: edit.plates.map(({ instance }) => instance.id === occurrence
      ? { ...instance, doc: { ...instance.doc, parameters: { ...instance.doc.parameters, [edit.parameter]: edit.height } } }
      : instance),
  };
  if (digestOf(derived) !== digestOf(candidate)) return { error: 'The replay changed inputs outside the selected occurrence height.' };
  const original = readPlate(base, edit.plate, edit.plate.height);
  if (!original) return { error: 'The original placed solid does not match its native dimensions.' };
  const native = [], occurrences = [];
  for (const instance of candidate.instances ?? []) {
    const plate = plateOf(candidate, instance);
    const after = plate && readPlate(candidate, plate, plate.height);
    if (!after) return { error: `The placed solid ${instance.id} does not match its native dimensions.` };
    native.push({ key: after.key, brep: after.brep });
    const before = instance.id === occurrence ? original.measurement : after.measurement;
    occurrences.push({ occurrence: instance.id, body: after.key, placement: placementOf(instance), before, after: after.measurement });
  }
  const changed = occurrences.find(entry => entry.occurrence === occurrence);
  if (!changed) return { error: 'The candidate lost the selected occurrence.' };
  const required = edit.plate.instance.doc.requirements?.filter(requirement => requirement.hard) ?? [];
  const hardChecks = [];
  if (required.length) {
    const report = await requirementEvidenceOf(candidate, occurrence, evaluate);
    if ('error' in report) return { error: report.error };
    for (const req of required) {
      const row = report.evidence.find(entry => entry.requirement?.id === req.id);
      if (!row || !isCurrentRequirement(row, occurrence, report.revision) || row.result.verdict !== 'pass')
        return { error: `Required check ${req.id} did not pass on ${occurrence}.` };
      hardChecks.push({ id: req.id, measured: row.result.number, verdict: row.result.verdict });
    }
  }
  return { native, bodySha256: changed.after.bodySha256, assemblySha256: digestOf(native),
    placedHeightEdit: { occurrence, parameter: edit.parameter, volumeChangeMm3: changed.after.volumeMm3 - changed.before.volumeMm3, occurrences, hardChecks } };
}
