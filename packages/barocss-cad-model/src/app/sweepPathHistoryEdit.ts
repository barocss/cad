import { checkBrep, massPropertiesOf, validateCurve } from '@barocss/cad';
import type { StudioDoc } from '../doc/types';
import { geometryOf, modelOf } from '../engine/directModel';
import { partSnapshot } from '../engine/part';
import { refusal } from '../engine/refusal';
import { canonical } from '../util/revision';
import type { Command, Values } from './commands';

const OK = { ok: true as const };
const SWEEP_PATH_DEFAULTS: Values = { path: '' };
import { racetrackPathPattern } from './profileCommands';
import { isFiniteNum as finite } from '../util/guards';

const only = (value: object, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key));
const documentKeys = ['format', 'schema', 'units', 'parameters', 'nextId', 'nodes', 'outputs', 'direct'];
const circleKeys = ['id', 'kind', 'profile', 'center', 'radius'];

/** Copy a visible world-mm curve so the Sweep owns its path. */
export function copiedSweepPath(doc: StudioDoc, id: string, racetrack: boolean) {
  const direct = doc.direct;
  if (!direct || !only(direct, ['sources', 'objects'])) return null;
  const [object, extra] = direct.objects.filter(candidate => candidate.id === id);
  if (!object || extra || !object.id || !object.name || object.hidden || object.trims !== undefined ||
    !only(object, ['id', 'name', 'source', 'geometry', 'hidden', 'trims']) ||
    !Object.hasOwn(direct.sources, object.source) || typeof direct.sources[object.source] !== 'string') return null;

  try {
    const model = modelOf(direct.sources[object.source]);
    if (model.lengthUnit !== 'mm' || !only(model, ['name', 'version', 'lengthUnit', 'objects']) ||
      model.objects.filter(geometry => geometry.id === object.geometry).length !== 1) return null;
    const curve = geometryOf(direct, object);
    if (curve.kind !== 'curve' || !only(curve, ['kind', 'id', 'degree', 'knots', 'controlPoints', 'weights'])) return null;
    const straight = (curve.degree === 1 && curve.controlPoints.length === 2) || (curve.degree === 2 && curve.controlPoints.length === 3);
    if (racetrack ? !racetrackPathPattern(curve) : !straight) return null;
    validateCurve(curve);
    return { name: object.name, path: { degree: curve.degree, knots: [...curve.knots],
      controlPoints: curve.controlPoints.map(([x, y, z]): [number, number, number] => [x, y, z]), weights: [...curve.weights] } };
  } catch { return null; }
}

export function sweepPathHistoryEdit(doc: StudioDoc, index: number, scope: 'all' | 'annular' = 'all'): Command | null {
  if (index !== 1 || doc.nodes.length !== 2) return null;
  const [profile, sweep] = doc.nodes;
  if (sweep.kind !== 'sweep-curve' || profile.kind !== 'sketch' || profile.profile !== 'circle') return null;
  const racetrack = sweep.mode === 'exact' && racetrackPathPattern(sweep.path);
  // The exact Sweep validates the complete rail, resolved bore and clearances during both builds.
  const annular = racetrack && profile.holes?.length === 1 && profile.holes[0].length === 1 && profile.holes[0][0].kind === 'arc';
  if (scope === 'annular' && !annular) return null;
  if (!only(doc, annular ? [...documentKeys, 'history', 'proposals'] : documentKeys) ||
    !only(profile, annular ? [...circleKeys, 'holes', 'sideTags'] : circleKeys) ||
    !Array.isArray(profile.center) || profile.center.length !== 2 || !profile.center.every(finite) ||
    !finite(profile.radius) || profile.radius <= 0 || (!racetrack && sweep.mode !== 'exact-straight') ||
    sweep.sketch !== 0 || !only(sweep, ['id', 'kind', 'sketch', 'name', 'path', 'mode']) ||
    doc.nodes.some(node => typeof node.id !== 'string' || !node.id) || profile.id === sweep.id ||
    Object.values(doc.outputs).some(output => !only(output, ['node', 'side']) || output.node !== 1 || output.side !== 'solid')) return null;

  const shells = annular ? 2 : 1;
  const prove = (candidate: StudioDoc) => {
    const [output, extra] = partSnapshot(candidate).outputs;
    if (!output || extra || output.id !== sweep.id || output.bodyCount !== 1 ||
      output.brep.bodies.length !== 1 || output.brep.bodies[0].kind !== 'solid')
      throw refusal('BAD_REFERENCE', 'Sweep needs one valid nonempty solid.');
    const { brep } = output, check = checkBrep(brep, { strict: true });
    if (!check.valid || (racetrack && (check.topology[0]?.genus !== shells || check.topology[0].shells !== shells)))
      throw refusal('BAD_REFERENCE', racetrack ? 'Sweep needs one valid closed racetrack.' : 'Sweep needs one valid nonempty solid.');
    if (annular && (brep.shells.some(shell => !shell.closed) || brep.coedges.some(use => !use.pcurve)))
      throw refusal('BAD_REFERENCE', 'Sweep needs a closed exterior and a closed bore with native boundary curves.');
    const volume = massPropertiesOf(output).volume;
    if (!finite(volume) || volume <= 0) throw refusal('BAD_REFERENCE', 'Sweep needs one valid nonempty solid.');
  };

  const options = (doc.direct?.objects ?? []).flatMap(object => {
    const copy = copiedSweepPath(doc, object.id, racetrack);
    return copy ? [{ value: object.id, label: copy.name }] : [];
  });
  if (!options.length) return null;
  const revision = canonical(doc);
  const current = (candidate: StudioDoc) => candidate === doc && canonical(candidate) === revision;
  return {
    id: 'edit', label: 'Edit Sweep path', icon: 'cad-sweep', group: 'modify',
    available: ctx => current(ctx.doc) ? OK : { ok: false, reason: 'Open the current Sweep in History again.' },
    defaults: () => SWEEP_PATH_DEFAULTS,
    fields: () => [{ kind: 'choice', key: 'path', label: 'Path', options: [{ value: '', label: 'Current copied path' }, ...options] }],
    steps: () => [{ label: 'Copied path', text: racetrack
      ? 'Choose a closed racetrack. This Sweep stores a copy of the selected curve. Face and edge identities may change.'
      : 'Exact requires a straight path; unsupported paths are refused in preview. Copy the selected curve. The original profile and source curves stay unchanged; later curve edits do not update this Sweep. Face and edge identities may change.', done: true }],
    build: (ctx, values) => {
      if (!current(ctx.doc)) throw refusal('BAD_REFERENCE', 'Open the current Sweep in History again.');
      if (typeof values.path !== 'string' || (values.path !== '' && !options.some(option => option.value === values.path)))
        throw refusal('VALUE', racetrack ? 'Choose a current closed racetrack path.' : 'Choose a current supported straight path.');
      prove(doc);
      if (values.path === '') return doc;
      const copy = copiedSweepPath(doc, values.path, racetrack);
      if (!copy) throw refusal('BAD_REFERENCE', 'The selected path is no longer available.');
      if (canonical(copy) === canonical({ name: sweep.name, path: sweep.path })) return doc;
      const next = { ...doc, nodes: [profile, { ...sweep, ...copy }] };
      prove(next);
      return next;
    },
  };
}
