// The editable dimensions of a feature, including those of the sketch it is made from: each field
// reads its value from the document's nodes and writes a changed copy of them using a pure per-call
// DimContext (zero module-global mutable state).
import { dimToExprString, isDimLinear, isDimObject, makeLinearDim, type Dim, type ModelNode } from '../doc/types';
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
    || (node?.kind === 'thin-extrude' && (f.key === 'draft' || f.key === 'draft2'))
    || ((node?.kind === 'revolve' || node?.kind === 'rotate' || node?.kind === 'draft') && f.key === 'deg')
    || (node?.kind === 'sheet-flange' && (f.key === 'ownBendRadius' || f.key === 'overlapRatio'))
    || (node?.kind === 'sheet-perforate' && f.key === 'angle')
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
    || (node?.kind === 'extrude' && f.key === 'insetMM')
    || (node?.kind === 'hole' && /^(step|about)[01]$/.test(f.key))
    || (node?.kind === 'mounting-boss' && (f.key === 'draft' || f.key === 'ribCount'))
    || (node?.kind === 'snap-fit' && (f.key === 'entryAngle' || f.key === 'retentionAngle' || f.key === 'direction'))
    || (node?.kind === 'vent' && (f.key === 'spokeCount' || f.key === 'angle'))
    || (node?.kind === 'cell-grid' && (f.key === 'draft' || f.key === 'angle' || f.key === 'maxCells'))
    || (node?.kind === 'profile-relief' && f.key === 'clearance');
}

function samePath(a: readonly (string | number)[], b: readonly (string | number)[]): boolean {
  return a.length === b.length && a.every((v, idx) => v === b[idx]);
}

function composeBoundDim(
  nodes: Nodes,
  at: readonly (string | number)[],
  name: string,
  scale: number,
  offset: number,
): Dim {
  // When binding a rectangle's width/depth (`max[0]` / `max[1]`) whose `min[k]` is itself parameterized,
  // compose a symbolic expression (e.g. `X + W` or `0.5 * W`) instead of freezing `min[k]`'s current value.
  if (at.length === 3 && typeof at[0] === 'number' && at[1] === 'max' && (at[2] === 0 || at[2] === 1)) {
    const sk = nodes[at[0]];
    if (sk?.kind === 'sketch' && sk.profile === 'rectangle') {
      const minDim = sk.min[at[2]];
      if (isDimObject(minDim)) {
        if (isDimLinear(minDim) && minDim.parameter === name) {
          const combinedScale = (minDim.scale ?? 1) + scale;
          if (Math.abs(combinedScale) > 1e-12) {
            return makeLinearDim(name, combinedScale, minDim.offset ?? 0);
          }
        }
        const rhs = makeLinearDim(name, scale, 0);
        return { expr: `${dimToExprString(minDim)} + ${dimToExprString(rhs)}` };
      }
    }
  }
  return makeLinearDim(name, scale, offset);
}

export function editFields(
  nodes: Nodes,
  i: number,
  params?: Record<string, number>,
  bearingAssembly?: BearingAssemblyInput,
  scope?: EditScope,
): EditField[] {
  const node = nodes[i], recipe = nodes[1];
  if (recipe?.kind === 'rounded-rectangle-inset' && (i === 0 || i === 1)) {
    return [];
  }
  const effectiveParams = params ?? scope?.doc?.parameters ?? {};
  const raw = editFieldsMechanical(nodes, i, bearingAssembly, scope, effectiveParams)
    ?? editFieldsCore(nodes, i, scope, effectiveParams);
  if (recipe?.kind === 'rounded-rectangle-inset' && i === 2 && node?.kind === 'extrude' && node.sketch === 1) {
    raw.unshift({
      kind: 'number', key: 'insetMM', label: 'Inset distance', unit: 'mm',
      get: n => n[1]?.kind === 'rounded-rectangle-inset' ? n[1].insetMM : NaN,
      set: (n, insetMM) => replace(n, 1, { ...recipe, insetMM }),
    });
  }
  if (!params || nodes[i]?.kind === 'linear-span-pattern' || nodes[i]?.kind === 'align' || nodes[i]?.kind === 'place-on-face') {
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
      bind: (n: Nodes, name: string, optionScale = 1) => {
        if (((n[i]?.kind === 'linear-feature-pattern' || n[i]?.kind === 'curve-feature-pattern') && f.key === 'count')
          || ((n[i]?.kind === 'rectangular-feature-pattern' || n[i]?.kind === 'fill-feature-pattern') && (f.key === 'count' || f.key === 'count2'))) return null;
        if (n[i]?.kind === 'fill-feature-pattern' && (f.key === 'anchorX' || f.key === 'anchorY')) return null;
        if (n[i]?.kind === 'extrude' && f.key === 'draft' && isSketchAnchoredCut(n, i)) return null;
        if (!Object.hasOwn(params, name)) return null;
        if (!Number.isFinite(optionScale) || optionScale === 0) return null;

        const p0 = params[name];
        const delta = p0 < 0 ? -1 : 1;
        const p1 = p0 + delta;
        const p2 = p0 + 2 * delta;

        const next = f.set(n, p0 * optionScale, createDimContext(params));
        const where = changedLeaf(n, next);
        if (where === 'many') return null;

        const probe1 = f.set(n, p1 * optionScale, createDimContext(params));
        const at1 = changedLeaf(next, probe1);
        if (!at1 || at1 === 'many') return null;
        if (where !== null && !samePath(where, at1)) return null;

        const probe2 = f.set(n, p2 * optionScale, createDimContext(params));
        const at2 = changedLeaf(next, probe2);
        if (!at2 || at2 === 'many' || !samePath(at1, at2)) return null;

        const y0 = getAt(next, at1);
        const y1 = getAt(probe1, at1);
        const y2 = getAt(probe2, at1);
        if (typeof y0 !== 'number' || typeof y1 !== 'number' || typeof y2 !== 'number') return null;
        if (!Number.isFinite(y0) || !Number.isFinite(y1) || !Number.isFinite(y2)) return null;

        const scale = (y1 - y0) / delta;
        if (!Number.isFinite(scale) || Math.abs(scale) <= 1e-12) return null;
        const offset = y0 - scale * p0;
        if (!Number.isFinite(offset)) return null;
        if (Math.abs((scale * p2 + offset) - y2) > 1e-9 * Math.max(1, Math.abs(y2))) return null;

        const dim = composeBoundDim(n, at1, name, scale, offset);
        const base = where === null ? n : next;
        return setAt(base, at1, dim) as ModelNode[];
      },
    } as BindableField;
  });
}
