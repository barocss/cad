// The editable dimensions of a feature, including those of the sketch it is made from: each field
// reads its value from the document's nodes and writes a changed copy of them using a pure per-call
// DimContext (zero module-global mutable state).
import type { ModelNode } from '../doc/types';
import type { BearingAssemblyInput } from '../engine/bearingContext';
import {
  changedLeaf, createDimContext, getAt, replace, setAt, toPlainEditField,
  type BindableField, type DimContext, type EditField, type EditScope, type Nodes, type RawEditField,
} from './editFieldContext';
import { isSketchAnchoredCut } from './editFieldHelpers';
import { editFieldsCore } from './editFieldsCore';
import { editFieldsMechanical } from './editFieldsMechanical';
import { sweepFixedAxes } from './profileCommands';
import { smoothLoftHeightKey } from './smoothLoftHeight';
import { smoothTurnAngleKey, smoothTurnWidthKey } from './smoothLoftTurn';

export { createDimContext, isSketchAnchoredCut, type BindableField, type DimContext, type EditField, type EditScope };

function isNonBindableField(node: ModelNode | undefined, f: RawEditField): boolean {
  if (f.kind !== 'number' || 'bind' in f) return true;
  return (node?.kind === 'sew' && f.key === 'tol')
    || (node?.kind === 'fillet' && (f.key === 'stationAt' || f.key === 'station2At'))
    || (node?.kind === 'fillet' && (f.key === 'rho' || f.key === 'tension'))
    || (node?.kind === 'extrude' && f.key === 'draft')
    || ((node?.kind === 'revolve' || node?.kind === 'rotate' || node?.kind === 'draft') && f.key === 'deg')
    || (node?.kind === 'sheet-flange' && f.key === 'ownBendRadius')
    || (node?.kind === 'revolve' && f.key === 'fixedAxisPosition')
    || (node?.kind === 'keyway' && f.key === 'angle')
    || (node?.kind === 'scale' && f.key === 'k')
    || (node?.kind === 'sweep-curve' && sweepFixedAxes.some(axis => axis.key === f.key))
    || (node?.kind === 'sweep' && /^bendAngle\d+$/.test(f.key))
    || ((node?.kind === 'linear-pattern' || node?.kind === 'circular-pattern') && f.key === 'count')
    || (node?.kind === 'circular-pattern' && f.key === 'span')
    || (node?.kind === 'shaft' && (f.key.startsWith('keyseatOffset') || f.key.startsWith('grooveOffset')))
    || f.key === smoothLoftHeightKey
    || f.key === smoothTurnAngleKey
    || f.key === smoothTurnWidthKey
    || f.key.startsWith('loftGuideControl')
    || f.key.endsWith('linkedInsetMM')
    || (node?.kind === 'hole' && /^(step|about)[01]$/.test(f.key));
}

export function editFields(
  nodes: Nodes,
  i: number,
  params?: Record<string, number>,
  bearingAssembly?: BearingAssemblyInput,
  scope?: EditScope,
): EditField[] {
  const node = nodes[i], recipe = nodes[1];
  if (recipe?.kind === 'rounded-rectangle-inset') {
    if (i !== 2 || node?.kind !== 'extrude' || node.sketch !== 1) return [];
    return [{
      kind: 'number', key: 'insetMM', label: 'Inset distance', unit: 'mm',
      get: n => n[1]?.kind === 'rounded-rectangle-inset' ? n[1].insetMM : NaN,
      set: (n, insetMM) => replace(n, 1, { ...recipe, insetMM }),
    }];
  }
  const effectiveParams = params ?? scope?.doc?.parameters ?? {};
  const raw = editFieldsMechanical(nodes, i, bearingAssembly, scope, effectiveParams)
    ?? editFieldsCore(nodes, i, scope, effectiveParams);
  if (!params || nodes[i]?.kind === 'linear-span-pattern' || nodes[i]?.kind === 'align') {
    return raw.map(toPlainEditField);
  }
  return raw.map(f => {
    if (isNonBindableField(node, f) || f.kind !== 'number') return toPlainEditField(f);
    return {
      ...f,
      get: n => f.get(n, createDimContext(params)),
      set: (n, v) => f.set(n, v, createDimContext(params)),
      param: (n: Nodes) => {
        const ctx = createDimContext(params);
        f.get(n, ctx);
        return ctx.seen.length === 1 ? ctx.seen[0] : null;
      },
      bind: (n: Nodes, name: string) => {
        if (((n[i]?.kind === 'linear-feature-pattern' || n[i]?.kind === 'curve-feature-pattern') && f.key === 'count')
          || ((n[i]?.kind === 'rectangular-feature-pattern' || n[i]?.kind === 'fill-feature-pattern') && (f.key === 'count' || f.key === 'count2'))) return null;
        if (n[i]?.kind === 'fill-feature-pattern' && (f.key === 'anchorX' || f.key === 'anchorY')) return null;
        if (n[i]?.kind === 'extrude' && f.key === 'draft' && isSketchAnchoredCut(n, i)) return null;
        if (!Object.hasOwn(params, name)) return null;
        const next = f.set(n, params[name], createDimContext(params));
        const where = changedLeaf(n, next);
        if (where === 'many') return null;
        if (where === null) {
          const probe = f.set(n, params[name] + 1, createDimContext(params)), at = changedLeaf(n, probe);
          if (!at || at === 'many' || getAt(probe, at) !== params[name] + 1) return null;
          return setAt(n, at, { parameter: name }) as ModelNode[];
        }
        return getAt(next, where) === params[name] ? setAt(next, where, { parameter: name }) as ModelNode[] : null;
      },
    } as BindableField;
  });
}
