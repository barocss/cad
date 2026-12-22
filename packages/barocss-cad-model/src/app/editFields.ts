// The editable dimensions of a feature, including those of the sketch it is made from: each field
// reads its value from the document's nodes and writes a changed copy of them using a pure per-call
// DimContext (zero module-global mutable state).
import { evaluateSafeExpression, SAFE_EXPR_CONSTANTS, SAFE_EXPR_FUNCTIONS } from '@barocss/cad';
import { dimToExprString, isDimExpr, isDimLinear, isDimObject, makeLinearDim, type Dim, type ModelNode } from '../doc/types';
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
    || (node?.kind === 'snap-groove' && f.key === 'angle')
    || (node?.kind === 'keyhole-slot' && f.key === 'angle')
    || (node?.kind === 'captive-nut-slot' && f.key === 'angle')
    || (node?.kind === 'panel-cutout' && f.key === 'angle')
    || (node?.kind === 'cable-grommet' && f.key === 'angle')
    || (node?.kind === 'vent' && (f.key === 'spokeCount' || f.key === 'angle'))
    || (node?.kind === 'web' && (f.key === 'rows' || f.key === 'columns' || f.key === 'spokeCount' || f.key === 'draft' || f.key === 'angle'))
    || (node?.kind === 'plastic-rest' && (f.key === 'draft' || f.key === 'angle'))
    || (node?.kind === 'crush-rib' && (f.key === 'count' || f.key === 'angle'))
    || (node?.kind === 'sheet-bridge-lance' && (f.key === 'legAngle' || f.key === 'count' || f.key === 'angle'))
    || (node?.kind === 'sheet-extruded-hole' && (f.key === 'count' || f.key === 'angle'))
    || (node?.kind === 'face-knurl' && (f.key === 'count' || f.key === 'helixAngle'))
    || (node?.kind === 'sheet-knockout' && (f.key === 'tabCount' || f.key === 'angle'))
    || (node?.kind === 'sheet-card-guide' && f.key === 'angle')
    || (node?.kind === 'sheet-half-shear' && f.key === 'angle')
    || (node?.kind === 'sheet-lance-tab' && (f.key === 'bendAngle' || f.key === 'angle'))
    || (node?.kind === 'sheet-flat-cut' && f.key === 'angleDeg')
    || (node?.kind === 'living-hinge' && f.key === 'angle')
    || (node?.kind === 'cell-grid' && (f.key === 'draft' || f.key === 'angle' || f.key === 'maxCells' || f.key === 'stagger' || f.key === 'cellAngle' || f.key === 'minClippedAreaRatio'))
    || (node?.kind === 'profile-relief' && f.key === 'clearance')
    || (node?.kind === 'sheet-lofted-flange' && (f.key === 'height' || f.key === 'baseW' || f.key === 'baseD' || f.key === 'topD' || f.key === 'topDepth' || f.key === 'facetsPerQuarter' || f.key === 'kFactor'))
    || (node?.kind === 'network-surface' && f.key === 'twist')
    || node?.kind === 'gusset'
    || node?.kind === 'end-cap'
    || (node?.kind === 'frame-base-plate' && f.key === 'angle')
    || (node?.kind === 'frame-lug' && f.key === 'angle')
    || (node?.kind === 'frame-clamp' && f.key === 'angle')
    || (node?.kind === 'frame-splice' && (f.key === 'boltsPerSide' || f.key === 'angle'))
    || (node?.kind === 'pipe-flange' && (f.key === 'boltCount' || f.key === 'rotation'))
    || (node?.kind === 'lobed-knob' && (f.key === 'lobeCount' || f.key === 'rotation'))
    || (node?.kind === 'ratchet-wheel' && (f.key === 'toothCount' || f.key === 'rakeAngle' || f.key === 'rotation'))
    || (node?.kind === 'geneva-wheel' && (f.key === 'slotCount' || f.key === 'rotation'))
    || (node?.kind === 'handwheel' && (f.key === 'spokeCount' || f.key === 'rotation'))
    || (node?.kind === 'eye-bolt' && f.key === 'rotation')
    || (node?.kind === 'shaft-collar' && (f.key === 'screwCount' || f.key === 'rotation'))
    || (node?.kind === 'bellcrank' && (f.key === 'armAngle' || f.key === 'rotation'))
    || (node?.kind === 't-slot-nut' && f.key === 'rotation')
    || (node?.kind === 'clevis-fork' && f.key === 'rotation')
    || (node?.kind === 'turnbuckle' && f.key === 'rotation')
    || (node?.kind === 'jaw-coupling' && (f.key === 'jawCount' || f.key === 'jawFillRatio' || f.key === 'rotation'))
    || (node?.kind === 'pillow-block' && f.key === 'rotation')
    || (node?.kind === 'frame-corner-bracket' && f.key === 'rotation')
    || (node?.kind === 'wing-nut' && f.key === 'rotation')
    || (node?.kind === 'rod-end' && f.key === 'rotation');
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

const BARE_PARAM_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const RESERVED_FN_SET = new Set<string>(SAFE_EXPR_FUNCTIONS);

function isBareParamName(expr: string, params: Readonly<Record<string, number>>): boolean {
  return BARE_PARAM_RE.test(expr)
    && !Object.hasOwn(SAFE_EXPR_CONSTANTS, expr)
    && !RESERVED_FN_SET.has(expr)
    && Object.hasOwn(params, expr);
}

function probeSingleLinearLeaf(
  n: Nodes,
  f: Extract<RawEditField, { kind: 'number' }>,
  params: Record<string, number>,
  baseValue: number,
  optionScale = 1,
): { where: (string | number)[] | null; at1: (string | number)[]; scale: number; offset: number; next: ModelNode[] } | null {
  const delta = baseValue < 0 ? -1 : 1;
  const p1 = baseValue + delta;
  const p2 = baseValue + 2 * delta;

  const next = f.set(n, baseValue * optionScale, createDimContext(params));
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
  const offset = y0 - scale * baseValue;
  if (!Number.isFinite(offset)) return null;
  if (Math.abs((scale * p2 + offset) - y2) > 1e-9 * Math.max(1, Math.abs(y2))) return null;

  return { where, at1, scale, offset, next };
}

function composeBoundExprDim(
  nodes: Nodes,
  at: readonly (string | number)[],
  expr: string,
  scale: number,
  offset: number,
): Dim {
  let inner = scale === 1 && offset === 0
    ? expr
    : offset === 0
      ? `(${expr}) * ${scale}`
      : `(${expr}) * ${scale} + ${offset}`;
  if (at.length === 3 && typeof at[0] === 'number' && at[1] === 'max' && (at[2] === 0 || at[2] === 1)) {
    const sk = nodes[at[0]];
    if (sk?.kind === 'sketch' && sk.profile === 'rectangle') {
      const minDim = sk.min[at[2]];
      if (isDimObject(minDim)) {
        const rhs = scale === 1 ? expr : `(${expr}) * ${scale}`;
        inner = `${dimToExprString(minDim)} + ${rhs}`;
      }
    }
  }
  return { expr: inner };
}

function readLeafExprForField(
  n: Nodes,
  i: number,
  f: Extract<RawEditField, { kind: 'number' }>,
  params: Record<string, number>,
): string | null {
  const cur = f.get(n, createDimContext(params));
  if (!Number.isFinite(cur)) return null;
  const probed = probeSingleLinearLeaf(n, f, params, cur, 1);
  if (!probed) return null;
  const leaf = getAt(n, probed.at1);
  if (!isDimObject(leaf)) return null;
  if (isDimLinear(leaf)) {
    const ls = leaf.scale ?? 1;
    const lo = leaf.offset ?? 0;
    if (Math.abs(ls - probed.scale) <= 1e-9 && Math.abs(lo - probed.offset) <= 1e-9) {
      return leaf.parameter;
    }
    return dimToExprString(leaf);
  }
  if (isDimExpr(leaf)) {
    const raw = leaf.expr.trim();
    if (probed.offset === 0 && probed.scale !== 1) {
      const suffix = ` * ${probed.scale}`;
      if (raw.startsWith('(') && raw.endsWith(`)${suffix}`)) {
        return raw.slice(1, raw.length - suffix.length - 1);
      }
    }
    return raw;
  }
  void i;
  return null;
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
      expr: (n: Nodes) => readLeafExprForField(n, i, f, params),
      bindExpr: (n: Nodes, rawExpr: string | null) => {
        if (rawExpr === null) {
          const val = f.get(n, createDimContext(params));
          return Number.isFinite(val) ? f.set(n, val, createDimContext(params)) : null;
        }
        if (((n[i]?.kind === 'linear-feature-pattern' || n[i]?.kind === 'circular-feature-pattern' || n[i]?.kind === 'curve-feature-pattern') && f.key === 'count')
          || ((n[i]?.kind === 'rectangular-feature-pattern' || n[i]?.kind === 'fill-feature-pattern') && (f.key === 'count' || f.key === 'count2'))) return null;
        if (n[i]?.kind === 'fill-feature-pattern' && (f.key === 'anchorX' || f.key === 'anchorY')) return null;
        if (n[i]?.kind === 'extrude' && f.key === 'draft' && isSketchAnchoredCut(n, i)) return null;
        const trimmed = rawExpr.trim();
        if (!trimmed) return null;
        if (isBareParamName(trimmed, params)) {
          const probed = probeSingleLinearLeaf(n, f, params, params[trimmed], 1);
          if (!probed) return null;
          const dim = composeBoundDim(n, probed.at1, trimmed, probed.scale, probed.offset);
          const base = probed.where === null ? n : probed.next;
          return setAt(base, probed.at1, dim) as ModelNode[];
        }
        const ev = evaluateSafeExpression(trimmed, params, { maxLength: 256, maxTokens: 96, maxDepth: 16 });
        if (!ev.ok || !Number.isFinite(ev.value)) return null;
        const probed = probeSingleLinearLeaf(n, f, params, ev.value, 1);
        if (!probed) return null;
        const dim = composeBoundExprDim(n, probed.at1, trimmed, probed.scale, probed.offset);
        const base = probed.where === null ? n : probed.next;
        return setAt(base, probed.at1, dim) as ModelNode[];
      },
      bind: (n: Nodes, name: string, optionScale = 1) => {
        if (((n[i]?.kind === 'linear-feature-pattern' || n[i]?.kind === 'circular-feature-pattern' || n[i]?.kind === 'curve-feature-pattern') && f.key === 'count')
          || ((n[i]?.kind === 'rectangular-feature-pattern' || n[i]?.kind === 'fill-feature-pattern') && (f.key === 'count' || f.key === 'count2'))) return null;
        if (n[i]?.kind === 'fill-feature-pattern' && (f.key === 'anchorX' || f.key === 'anchorY')) return null;
        if (n[i]?.kind === 'extrude' && f.key === 'draft' && isSketchAnchoredCut(n, i)) return null;
        if (!Object.hasOwn(params, name)) return null;
        if (!Number.isFinite(optionScale) || optionScale === 0) return null;

        const probed = probeSingleLinearLeaf(n, f, params, params[name], optionScale);
        if (!probed) return null;
        const dim = composeBoundDim(n, probed.at1, name, probed.scale, probed.offset);
        const base = probed.where === null ? n : probed.next;
        return setAt(base, probed.at1, dim) as ModelNode[];
      },
    } as BindableField;
  });
}
