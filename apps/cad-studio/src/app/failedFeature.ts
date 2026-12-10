import { featureLabel, usesOf, type ModelNode } from '@barocss/cad-model/engine/doc';
import { featureId, nodeIndexOf } from '@barocss/cad-model/engine/ids';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import { isShellKind } from '@barocss/cad-model/engine';

export type FeatureFailure = FriendlyError & { failedFeature?: string; historyField?: string };

export function linkedInsetHistoryFailure(error: FriendlyError, accepted: readonly ModelNode[], candidate: readonly ModelNode[], editIndex: number): FeatureFailure | undefined {
  const id = error.linkedInsetFeature;
  if (!id) return;
  const index = nodeIndexOf(accepted, id), sketch = accepted[index], next = candidate[index];
  if (sketch?.kind !== 'sketch' || !sketch.association || next?.kind !== 'sketch' || !next.association) return;
  const failedFeature = failedFeatureText(id, candidate, accepted);
  if (next.association.insetMM !== sketch.association.insetMM) {
    return { ...error, title: 'Linked inset distance is too large',
      hint: `Enter a smaller Linked inset distance for ${next.association.face} or reset this edit.`, failedFeature };
  }
  const { face, insetMM } = sketch.association;
  if (!isSourceDependency(accepted, sketch.association.source.node, editIndex)) return;
  return { ...error, title: 'The linked inset opening closes',
    hint: `The ${insetMM} mm inset on ${face} fails with the new source size. Increase the source dimension or reset this edit.`,
    failedFeature };
}

function isSourceDependency(nodes: readonly ModelNode[], source: number, edited: number): boolean {
  const pending = [source], seen = new Set<number>();
  for (const index of pending) {
    const node = nodes[index];
    if (!node || index < edited || seen.has(index)) continue;
    if (index === edited) return true;
    seen.add(index);
    pending.push(...usesOf(node, nodes));
  }
  return false;
}

const APPENDED_PREVIEW_KINDS = new Set<ModelNode['kind']>([
  'replace-face',
  'face-thread',
  'face-dome',
  'crush-rib',
  'face-knurl',
  'blind-drill-hole',
  'draft',
  'chamfer',
  'extrude',
  'revolve',
  'sweep',
  'sweep-curve',
  'loft',
  'vent',
  'web',
  'plastic-rest',
  'living-hinge',
  'frame-base-plate',
  'frame-lug',
  'frame-clamp',
  'frame-splice',
  'mounting-boss',
  'lip-groove',
  'snap-fit',
  'snap-groove',
  'keyhole-slot',
  'captive-nut-slot',
  'panel-cutout',
  'cable-grommet',
  'weld-bead',
  'end-cap',
  'gusset',
  'cell-grid',
  'rib',
  'keyway',
  'retaining-ring',
  'oring-gland',
  'thicken',
  'trim-surface',
  'extend-surface',
  'cap-surface',
  'reverse-surface',
  'unstitch-surface',
  'untrim-surface',
  'surface-extrude',
  'surface-revolve',
  'surface-loft',
  'surface-sweep',
  'offset-surface',
  'ruled-surface',
  'surface-patch',
  'boundary-fill',
  'band-surface',
  'blend-surface',
  'network-surface',
]);

/** Resolve a reported feature in the evaluated input and the command's accepted history. */
export function failedFeatureText(id: string | undefined, evaluated: readonly ModelNode[], history: readonly ModelNode[]): string | undefined {
  if (!id) return undefined;
  const evaluatedIndex = nodeIndexOf(evaluated, id), historyIndex = nodeIndexOf(history, id);
  const node = history[historyIndex];
  // An exact newly previewed Hole is not a missing History step. Keep unknown/generated IDs visible.
  if (historyIndex < 0 && evaluated[evaluatedIndex]?.kind === 'hole' && featureId(evaluated, evaluatedIndex) === id) return;
  // An exact appended preview feature belongs to the uncommitted command preview, not a missing History step.
  const evaluatedKind = evaluated[evaluatedIndex]?.kind;
  if (historyIndex < 0 && evaluatedIndex === history.length && evaluated.length === history.length + 1
    && (isShellKind(evaluatedKind) || (evaluatedKind !== undefined && APPENDED_PREVIEW_KINDS.has(evaluatedKind)))
    && featureId(evaluated, evaluatedIndex) === id
    && history.every((n, i) => n === evaluated[i])) return;
  // A newly previewed Sew has copied source surfaces, but no accepted History step yet.
  if (historyIndex < 0 && evaluated[evaluatedIndex]?.kind === 'sew') return;
  if (node && evaluated[evaluatedIndex]?.kind === node.kind && featureId(evaluated, evaluatedIndex) === featureId(history, historyIndex)) {
    return `${featureLabel(node, historyIndex, history)} (${id})`;
  }
  return `${id} · no matching history step`;
}

export function loftHistoryFailure(error: FeatureFailure, accepted: readonly ModelNode[], candidate: readonly ModelNode[], index: number): FeatureFailure | undefined {
  const before = accepted[index], after = candidate[index];
  if (before?.kind !== 'loft' || after?.kind !== 'loft' || error.feature !== featureId(candidate, index)) return;
  const vertex = /\bloft: guide must pass through a vertex of section (\d+)\b/.exec(error.detail);
  if (vertex) {
    const section = Number(vertex[1]);
    if (section >= after.sections.length) return;
    const label = `Section ${section + 1}`;
    const changedSource = before.from?.[section] !== after.from?.[section];
    const changedProfile = accepted[before.sections[section]?.sketch] !== candidate[after.sections[section].sketch];
    const action = changedSource ? `In ${label} source, choose another sketch or select Reset.`
      : changedProfile ? `Check the dimensions of ${label} or select Reset.`
      : 'In Guide (copied), choose another guide or select Reset.';
    return { ...error, title: `The Loft guide misses ${label}`, hint: `The guide must pass through a vertex of ${label}. ${action}`, detail: '',
      historyField: changedSource ? `loftSource${section}` : changedProfile ? undefined : 'loftGuide' };
  }
  const reason = error.detail.match(/guide (?:must (?:start on the bottom section|end on the top section)[^\n]*|endpoints must exactly match[^\n]*)/i)?.[0];
  if (!reason) return;
  const changedSection = JSON.stringify(before.from) !== JSON.stringify(after.from);
  return { ...error, title: 'Loft guide does not meet the sections',
    hint: `${reason[0].toUpperCase()}${reason.slice(1)}. Choose another ${changedSection ? 'section' : 'guide'} or reset the edit.`, detail: '' };
}

/** Explain failures of this edge finish without applying its advice to an upstream feature. */
export function edgeFinishFailure(error: FriendlyError, feature: ModelNode | undefined): FeatureFailure {
  if (!feature || !error.feature || error.feature !== feature.id) return error;
  if (feature.kind === 'fillet' && error.code === 'CAPABILITY'
    && (feature.section?.kind === 'conic' || feature.section?.kind === 'g2')) {
    const corner = /^edge ([^\r\n]+): a (conic|G2) fillet where the ball rolls round an edge at a corner is not supported yet$/.exec(error.detail);
    if (corner?.[0] === error.detail && feature.edges.includes(corner[1])
      && corner[2] === (feature.section.kind === 'conic' ? 'conic' : 'G2')) {
      return { ...error, title: 'This section cannot turn this corner',
        hint: 'Try Circular with the same picked edges.', historyField: 'shape' };
    }
  }
  if (feature.kind === 'fillet' && error.code === 'GEOMETRY'
    && /^B-rep: analytic Boolean: the result is not a manifold solid\b/.test(error.detail)) {
    return { ...error, title: 'The fillet could not make a solid', hint: 'Pick another edge for this fillet.' };
  }
  if (feature.kind === 'chamfer' && error.code === 'CAPABILITY'
    && /^edge .+: chamfers between general faces are not supported yet$/.test(error.detail)) {
    return { ...error, title: 'The chamfer does not support these faces',
      hint: 'Pick an edge between two flat faces, or a circular rim where a flat face meets a cylinder at a right angle.' };
  }
  return error;
}

/** Recovery belongs to the upstream Split editor, not to the unchanged downstream Hole. */
export function splitDependentHoleFailure(error: FeatureFailure, accepted: readonly ModelNode[], candidate: readonly ModelNode[], index: number): FeatureFailure | undefined {
  const before = accepted[index], after = candidate[index];
  if (before?.kind !== 'split' || after?.kind !== 'split' || before.id !== after.id
    || !error.feature
    || accepted.length !== candidate.length || accepted.some((node, i) => i !== index && node !== candidate[i])) return;
  const failed = nodeIndexOf(candidate, error.feature);
  const hole = candidate[failed];
  if (failed <= index || hole?.kind !== 'hole' || !isSourceDependency(candidate, failed, index)) return;
  if (error.code === 'REFERENCE' && typeof hole.face === 'string' && hole.face
    && error.detail === `no face ${hole.face} on the target`) {
    return { ...error, title: 'The Hole entry face is missing',
      hint: `The saved entry face ${hole.face} is no longer on the Hole target. Restore the previous Split At or Normal, or select Reset. The Hole reference has not been changed.` };
  }
  if (!/misses the target/i.test(error.detail)) return;
  return { ...error, hint: 'Restore the previous Split At or Normal, or select Reset. To move the Hole centre, close this edit first and edit that Hole in History.' };
}

/** Only an owned Hole depth-only edit may interpret this exact native point-contact refusal. */
export function holeDepthContactFailure(error: FeatureFailure, accepted: readonly ModelNode[], candidate: readonly ModelNode[], index: number): FeatureFailure | undefined {
  const before = accepted[index], after = candidate[index];
  if (before?.kind !== 'hole' || after?.kind !== 'hole' || !before.id || before.id !== after.id
    || error.feature !== before.id || error.code !== 'GEOMETRY'
    || accepted.filter(node => node.id === before.id).length !== 1 || candidate.filter(node => node.id === before.id).length !== 1
    || accepted.length !== candidate.length || accepted.some((node, i) => i !== index && node !== candidate[i])
    || typeof before.depth !== 'number' || !Number.isFinite(before.depth)
    || typeof after.depth !== 'number' || !Number.isFinite(after.depth) || before.depth === after.depth
    || JSON.stringify(before) !== JSON.stringify({ ...after, depth: before.depth })) return;
  const match = /^B-rep: analytic Boolean: the result's boundary touches itself at \(([^(),]+), ([^(),]+), ([^(),]+)\), where one surface only touches another: not a manifold solid \(the inputs touch along an edge or at a vertex\)$/.exec(error.detail);
  if (!match || !match.slice(1).every(value => /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value)))) return;
  return { ...error, title: 'Hole depth creates a point contact',
    hint: `The result touches itself at (${match.slice(1).join(', ')}) mm. Change Depth or select Reset to restore the accepted Hole.` };
}
