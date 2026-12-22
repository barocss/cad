import { formatRegionSelectionLabel, formatRegionSelectionValue, parseRegionSelectionValue } from '../engine/sketchRegions';
// Core feature-editor fields for construction planes, sketches, extrusions, revolves, sweeps, and lofts.
import { withExtrusionHeight } from '../doc/graph';
import { type ModelNode } from '../doc/types';
import { add, dot, scale, sub } from '../engine/vec3';
import { EMPTY_DIM_CONTEXT, makeNumberAdder, replace, type EditScope, type Nodes, type RawEditField } from './editFieldContext';
import { anchoredCut, cutDepthModeField, editableCutDepth, editableRevolveSketchAxis, isSketchAnchoredCut, revolveSketchAxisField, sketchFields } from './editFieldHelpers';
import { fixedRevolveAxisPosition, setFixedRevolveAxisPosition } from './fixedRevolveAxisPosition';
import { hasLineArcScrewSections, hasLineArcTurnSections } from './lineArcScrew';
import { copyLoftGuide } from './loftGuides';
import { loftSectionSourceFields } from './loftSectionEdit';
import { closedCubic, defaultSweepDirection, racetrackPathPattern, sweepFixedAxes, sweepFrameOptions, sweepGuideChoices, sweepMidpointScale, sweepMidpointTwist, sweepPath } from './profileCommands';
import type { StudioDoc } from '../engine/doc';
import { smoothLoftHeightField } from './smoothLoftHeight';
import { hasExternalScrewSections, hasTriangularTurnSections, smoothLoftTurnAngleField, smoothLoftTurnWidthField } from './smoothLoftTurn';
import { editFieldsCoreHolesAndFinishes } from './editFieldsCoreHolesAndFinishes';
import { editFieldsCorePatternsAndPlastic } from './editFieldsCorePatternsAndPlastic';
import { editFieldsCoreSurfaces } from './editFieldsCoreSurfaces';

type OpenSweepRail = { degree: number; controlPoints: readonly unknown[]; knots: readonly number[]; weights: readonly number[] };
const PLANE_PLACEMENT_OPTIONS = [{ value: 'ratio', label: 'Ratio (0–1)' }, { value: 'distance', label: 'Distance (mm)' }] as const;
const MEASURE_FROM_OPTIONS = [{ value: 'start', label: 'Start' }, { value: 'end', label: 'End' }] as const;
const TANGENT_FLIP_OPTIONS = [{ value: 'forward', label: 'Along tangent (+T)' }, { value: 'flipped', label: 'Flipped (−T)' }] as const;
const OPPOSITE_FLIP_OPTIONS = [{ value: 'forward', label: 'Default' }, { value: 'flipped', label: 'Opposite / Flipped' }] as const;
const ANGLE_FLIP_OPTIONS = [{ value: 'forward', label: 'Forward (+angle)' }, { value: 'flipped', label: 'Reversed (−angle)' }] as const;
const DEFAULT_FLIP_OPTIONS = [{ value: 'forward', label: 'Default' }, { value: 'flipped', label: 'Flipped' }] as const;
const MIDPLANE_BRANCH_OPTIONS = [{ value: 'primary', label: 'Internal / primary' }, { value: 'alternate', label: 'Alternate (orthogonal)' }] as const;
const THIN_EXTRUDE_SIDE_OPTIONS = [
  { value: 'one-side', label: 'One side' },
  { value: 'other-side', label: 'Other side' },
  { value: 'symmetric', label: 'Symmetric' },
] as const;
const THIN_EXTRUDE_CAP_OPTIONS = [
  { value: 'miter', label: 'Miter' },
  { value: 'round', label: 'Round' },
  { value: 'square', label: 'Square' },
] as const;
const REVOLVE_DIRECTION_OPTIONS = [
  { value: 'one-side', label: 'One side' },
  { value: 'symmetric', label: 'Symmetric' },
  { value: 'two-sided', label: 'Two-sided' },
] as const;
const BEND_TOWARD_OPTIONS = [
  { value: 'x', label: '+X' },
  { value: '-x', label: '−X' },
  { value: 'y', label: '+Y' },
  { value: '-y', label: '−Y' },
] as const;
function openNurbsRail(path: OpenSweepRail): boolean {
  if (path.degree < 3 || path.degree > 5) return false;
  const first = path.controlPoints[0], last = path.controlPoints.at(-1);
  if (Array.isArray(first) && Array.isArray(last) && first.length === 3 && last.length === 3
    && first.every((x, i) => Number.isFinite(x) && x === last[i])) return false;
  return true;
}
function sweepOpenPathChoices(doc: Pick<StudioDoc, 'direct'>) {
  return doc.direct?.objects.flatMap(({ id, hidden }) => {
    if (hidden) return [];
    const copy = sweepPath(doc, [id]);
    return typeof copy !== 'string' && openNurbsRail(copy.path)
      ? [{ value: id, label: copy.name, copied: copy }] : [];
  }) ?? [];
}

export function editFieldsCore(
  nodes: Nodes,
  i: number,
  scope: EditScope | undefined,
  parameters: Record<string, number>,
): RawEditField[] {
  const node = nodes[i], out: RawEditField[] = [];
  if (!node) return out;
  const self = <T extends ModelNode>(n: Nodes) => n[i] as T;
  const number = makeNumberAdder(i, out);
  switch (node.kind) {
    case 'plane-along-path': {
      out.push({
        kind: 'choice',
        key: 'mode',
        label: 'Position by',
        options: PLANE_PLACEMENT_OPTIONS,
        get: n => self<typeof node>(n).distanceMm !== undefined ? 'distance' : 'ratio',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'distance') {
            delete next.t;
            next.distanceMm = cur.distanceMm ?? 0;
          } else {
            delete next.distanceMm;
            next.t = cur.t ?? 0.5;
          }
          return replace(n, i, next);
        },
      });
      if (node.distanceMm !== undefined) {
        number('distanceMm', 'Distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distanceMm ?? 0), (n, v) => {
          const cur = n as typeof node;
          const next = { ...cur, distanceMm: Math.max(0, v) };
          delete next.t;
          return next;
        });
      } else {
        number('t', 'Ratio t', undefined, n => (n as typeof node).t ?? 0.5, (n, v) => {
          const cur = n as typeof node;
          const next = { ...cur, t: Math.min(1, Math.max(0, v)) };
          delete next.distanceMm;
          return next;
        });
      }
      out.push({
        kind: 'choice',
        key: 'fromEnd',
        label: 'Measure from',
        options: MEASURE_FROM_OPTIONS,
        get: n => self<typeof node>(n).fromEnd ? 'end' : 'start',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'end') next.fromEnd = true;
          else delete next.fromEnd;
          return replace(n, i, next);
        },
      });
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Normal',
        options: TANGENT_FLIP_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'flipped' : 'forward',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'flipped') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    }
    case 'tangent-plane': {
      if (node.angleDeg !== undefined || (!node.referencePoint && !node.parallelPlane)) {
        number('angleDeg', 'Angle', '°', (n, ctx) => ctx.num((n as typeof node).angleDeg ?? 0), (n, angleDeg) => ({
          ...(n as typeof node),
          angleDeg,
        }));
      }
      if (node.elevationDeg !== undefined) {
        number('elevationDeg', 'Elevation', '°', (n, ctx) => ctx.num((n as typeof node).elevationDeg ?? 0), (n, elevationDeg) => ({
          ...(n as typeof node),
          elevationDeg,
        }));
      }
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Orientation',
        options: OPPOSITE_FLIP_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'flipped' : 'forward',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'flipped') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    }
    case 'plane-at-angle': {
      number('angleDeg', 'Angle', '°', (n, ctx) => ctx.num((n as typeof node).angleDeg), (n, angleDeg) => ({
        ...(n as typeof node),
        angleDeg,
      }));
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Direction',
        options: ANGLE_FLIP_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'flipped' : 'forward',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'flipped') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    }
    case 'three-point-plane': {
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Normal',
        options: DEFAULT_FLIP_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'flipped' : 'forward',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'flipped') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    }
    case 'midplane': {
      out.push({
        kind: 'choice',
        key: 'alternate',
        label: 'Bisector',
        options: MIDPLANE_BRANCH_OPTIONS,
        get: n => self<typeof node>(n).alternate ? 'alternate' : 'primary',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'alternate') next.alternate = true;
          else delete next.alternate;
          return replace(n, i, next);
        },
      });
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Normal',
        options: DEFAULT_FLIP_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'flipped' : 'forward',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'flipped') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    }
    case 'offset-plane': {
      number('offset', 'Offset', 'mm', (n, ctx) => ctx.num((n as typeof node).offset), (n, offset) => ({ ...(n as typeof node), offset }));
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Normal',
        options: DEFAULT_FLIP_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'flipped' : 'forward',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'flipped') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    }
    case 'driven-sketch': case 'sketch': return sketchFields(nodes, i, '', parameters);
    case 'region-extrude':
      number('h', 'Distance', 'mm', (n, ctx) => ctx.num((n as typeof node).height), (n, height) => ({ ...(n as typeof node), height }));
      break;
    case 'extrude': {
      const exSrc = nodes[node.sketch];
      if (exSrc?.kind === 'sketch' && exSrc.regions?.length) {
        const total = exSrc.regions.length + 1;
        const curVal = node.regions?.length ? formatRegionSelectionValue(node.regions, total) : 'all';
        const opts: { value: string; label: string }[] = [{ value: 'all', label: 'All regions' }];
        if (node.regions && node.regions.length > 1 && curVal !== 'all') {
          opts.push({ value: curVal, label: formatRegionSelectionLabel(node.regions) });
        }
        for (let rIdx = 0; rIdx < total; rIdx++) opts.push({ value: String(rIdx), label: `Region ${rIdx + 1}` });
        out.push({
          kind: 'choice', key: 'region', label: 'Region', options: opts,
          get: n => {
            const cur = self<typeof node>(n);
            return cur.regions?.length ? formatRegionSelectionValue(cur.regions, total) : 'all';
          },
          set: (n, value) => {
            const cur = self<typeof node>(n);
            const parsed = parseRegionSelectionValue(value, total);
            if (parsed.kind === 'all') {
              const next = { ...cur };
              delete next.regions;
              return replace(n, i, next);
            }
            if (parsed.kind === 'subset') {
              return replace(n, i, { ...cur, regions: parsed.indices });
            }
            return [...n];
          },
        });
      }
      if (editableCutDepth(nodes, i)) out.push(cutDepthModeField(i));
      if (!node.regions?.length) out.push(...sketchFields(nodes, node.sketch, '', parameters));
      if (node.cutDepth === 'through' || (node.to !== undefined && node.height === undefined)) break;
      out.push({
        kind: 'number', key: 'h', label: 'Distance', unit: 'mm',
        get: (n, ctx = EMPTY_DIM_CONTEXT) => {
          const height = ctx.num(self<typeof node>(n).height ?? 0);
          return isSketchAnchoredCut(n, i) ? Math.abs(height) : height;
        },
        set: (n, height) => {
          const current = self<typeof node>(n);
          if (isSketchAnchoredCut(n, i)) {
            return Number.isFinite(height) && height > 0 ? replace(n, i, anchoredCut(current, height, current.draft ?? 0)) : [...n];
          }
          return replace(n, i, withExtrusionHeight(current, n[current.sketch], height));
        },
      });
      // An extrusion starts at this distance along the sketch normal, not at a world Z coordinate.
      const profile = nodes[node.sketch];
      const n = profile?.kind === 'sketch' ? profile.plane?.normal : undefined;
      const startLabel = n && (n[0] !== 0 || n[1] !== 0) ? 'Start offset' : 'Start Z';
      number('from', startLabel, 'mm', (n, ctx) => ctx.num((n as typeof node).from ?? 0), (n, v) => ({ ...(n as typeof node), from: v }));
      out.push({
        kind: 'number', key: 'draft', label: 'Draft', unit: '°',
        get: n => self<typeof node>(n).draft ?? 0,
        set: (n, draft) => {
          const tool = self<typeof node>(n);
          if (!Number.isFinite(draft)) return [...n];
          return replace(n, i, isSketchAnchoredCut(n, i) ? anchoredCut(tool, Math.abs(Number(tool.height)), draft) : { ...tool, draft });
        },
      });
      break;
    }
    case 'thin-extrude':
      if (node.sketch !== undefined) out.push(...sketchFields(nodes, node.sketch, '', parameters));
      number('wallThickness', 'Thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).wallThickness), (n, wallThickness) => (wallThickness > 0 ? { ...(n as typeof node), wallThickness } : n));
      out.push({
        kind: 'choice', key: 'wallSide', label: 'Side',
        options: THIN_EXTRUDE_SIDE_OPTIONS,
        get: n => self<typeof node>(n).wallSide ?? 'one-side',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), wallSide: v as typeof node['wallSide'] }),
      });
      out.push({
        kind: 'choice', key: 'endCap', label: 'End cap',
        options: THIN_EXTRUDE_CAP_OPTIONS,
        get: n => self<typeof node>(n).endCap ?? 'miter',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), endCap: v as typeof node['endCap'] }),
      });
      if ((node.extent ?? 'blind') !== 'to-object') {
        number('h', node.extent === 'two-sided' ? 'Distance 1' : 'Distance', 'mm',
          (n, ctx) => ctx.num((n as typeof node).height ?? 10),
          (n, height) => ({ ...(n as typeof node), height }));
      }
      if (node.extent === 'two-sided') {
        number('height2', 'Distance 2', 'mm',
          (n, ctx) => ctx.num((n as typeof node).height2 ?? 0),
          (n, height2) => (height2 >= 0 ? { ...(n as typeof node), height2 } : n));
      }
      number('from', 'Start offset', 'mm', (n, ctx) => ctx.num((n as typeof node).from ?? 0), (n, from) => ({ ...(n as typeof node), from }));
      number('draft', 'Draft', '°', n => (n as typeof node).draft ?? 0, (n, draft) => ({ ...(n as typeof node), draft }));
      if (node.extent === 'two-sided') {
        number('draft2', 'Draft 2', '°', n => (n as typeof node).draft2 ?? (n as typeof node).draft ?? 0, (n, draft2) => ({ ...(n as typeof node), draft2 }));
      }
      break;
    case 'revolve': {
      const fixedAxis = scope?.doc?.direct === undefined && !scope?.doc?.instances?.length ? fixedRevolveAxisPosition(nodes, i) : undefined;
      if (fixedAxis) out.push({
        kind: 'number', key: 'fixedAxisPosition', label: fixedAxis.coordinate === 0 ? 'Axis X' : 'Axis Y', unit: 'mm',
        get: ns => fixedRevolveAxisPosition(ns, i)?.value ?? NaN, set: (ns, value) => setFixedRevolveAxisPosition(ns, i, value),
      });
      const rvSrc = nodes[node.sketch];
      if (rvSrc?.kind === 'sketch' && rvSrc.regions?.length) {
        const total = rvSrc.regions.length + 1;
        const curVal = node.regions?.length ? formatRegionSelectionValue(node.regions, total) : 'all';
        const opts: { value: string; label: string }[] = [{ value: 'all', label: 'All regions' }];
        if (node.regions && node.regions.length > 1 && curVal !== 'all') {
          opts.push({ value: curVal, label: formatRegionSelectionLabel(node.regions) });
        }
        for (let rIdx = 0; rIdx < total; rIdx++) opts.push({ value: String(rIdx), label: `Region ${rIdx + 1}` });
        out.push({
          kind: 'choice', key: 'region', label: 'Region', options: opts,
          get: n => {
            const cur = self<typeof node>(n);
            return cur.regions?.length ? formatRegionSelectionValue(cur.regions, total) : 'all';
          },
          set: (n, value) => {
            const cur = self<typeof node>(n);
            const parsed = parseRegionSelectionValue(value, total);
            if (parsed.kind === 'all') {
              const next = { ...cur };
              delete next.regions;
              return replace(n, i, next);
            }
            if (parsed.kind === 'subset') {
              return replace(n, i, { ...cur, regions: parsed.indices });
            }
            return [...n];
          },
        });
      }
      if (editableRevolveSketchAxis(nodes, i)) out.push(revolveSketchAxisField(i));
      if (!node.regions?.length) out.push(...sketchFields(nodes, node.sketch, '', parameters));
      out.push({
        kind: 'choice', key: 'direction', label: 'Direction',
        options: REVOLVE_DIRECTION_OPTIONS,
        get: n => {
          const d = self<typeof node>(n).direction;
          return d === 'symmetric' || d === 'two-sided' ? d : 'one-side';
        },
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const curAngle = cur.angle ?? 360;
          if (value === 'symmetric') {
            const next: typeof node = { ...cur, direction: 'symmetric', angle: curAngle >= 360 ? 180 : curAngle };
            delete next.angle2;
            return replace(n, i, next);
          }
          if (value === 'two-sided') {
            const angle = curAngle >= 360 ? 120 : curAngle;
            const angle2 = cur.angle2 && cur.angle2 > 0 ? Math.min(cur.angle2, Math.max(1, 360 - angle)) : Math.min(60, Math.max(1, 360 - angle));
            return replace(n, i, { ...cur, direction: 'two-sided', angle, angle2 });
          }
          const next: typeof node = { ...cur };
          delete next.direction;
          delete next.angle2;
          return replace(n, i, next);
        },
      });
      const angleLabel = node.direction === 'symmetric' ? 'Total angle' : node.direction === 'two-sided' ? 'Angle 1' : 'Angle';
      number('deg', angleLabel, '°', n => (n as typeof node).angle ?? 360, (n, v) => ({ ...(n as typeof node), angle: v }));
      if (node.direction === 'two-sided') {
        number('deg2', 'Angle 2', '°', n => (n as typeof node).angle2 ?? 60, (n, v) => ({ ...(n as typeof node), angle2: v }));
      }
      break;
    }
    case 'sweep-curve': {
      if (!node.mode) return [];
      const sketch = nodes[node.sketch];
      const rectangle = node.mode === 'exact' && sketch?.kind === 'sketch' && sketch.profile === 'rectangle'
        && !sketch.holes?.length && racetrackPathPattern(node.path);
      const fields = sketchFields(nodes, node.sketch, '', parameters).filter(({ key }) => key === 'dia' || (rectangle && (key === 'w' || key === 'd')));
      if ((node.sectionLaw || node.frameLaw) && !node.guide && closedCubic(node.path)) fields.push({
        kind: 'choice', key: 'sweepFrame', label: 'Section frame', options: sweepFrameOptions,
        get: n => {
          const law = self<typeof node>(n).frameLaw;
          return typeof law === 'string' ? law : law?.kind ?? 'automatic';
        },
        set: (n, value) => {
          const current = self<typeof node>(n);
          if (value === 'frenet' || value === 'binormal') return replace(n, i, { ...current, frameLaw: value });
          if (value === 'fixed') {
            if (typeof current.frameLaw === 'object' && current.frameLaw?.kind === 'fixed') return [...n];
            return replace(n, i, { ...current, frameLaw: { kind: 'fixed', direction: defaultSweepDirection } });
          }
          if (value !== 'automatic') return [...n];
          const updated = { ...current, sectionLaw: current.sectionLaw ?? { twist: 0, scale: 1 } };
          delete updated.frameLaw;
          return replace(n, i, updated);
        },
      });
      if (typeof node.frameLaw === 'object' && node.frameLaw?.kind === 'fixed') fields.push(...sweepFixedAxes.map(({ key, label }, axis): RawEditField => ({
        kind: 'number', key, label,
        get: n => {
          const law = self<typeof node>(n).frameLaw;
          return typeof law === 'object' && law?.kind === 'fixed' ? law.direction[axis] : defaultSweepDirection[axis];
        },
        set: (n, value) => {
          const current = self<typeof node>(n), law = current.frameLaw;
          if (typeof law !== 'object' || law?.kind !== 'fixed') return [...n];
          const direction: typeof law.direction = [law.direction[0], law.direction[1], law.direction[2]];
          direction[axis] = value;
          return replace(n, i, { ...current, frameLaw: { kind: 'fixed', direction } });
        },
      })));
      if (node.sectionLaw || node.guide || node.frameLaw) {
        fields.push({
          kind: 'number', key: sweepMidpointTwist.key, label: sweepMidpointTwist.label, unit: '°',
          get: n => self<typeof node>(n).sectionLaw?.twist ?? 0,
          set: (n, twist) => {
            const current = self<typeof node>(n);
            return replace(n, i, { ...current, sectionLaw: { twist, scale: current.sectionLaw?.scale ?? 1 } });
          },
        }, {
          kind: 'number', key: sweepMidpointScale.key, label: sweepMidpointScale.label,
          get: n => self<typeof node>(n).sectionLaw?.scale ?? 1,
          set: (n, scaleVal) => {
            const current = self<typeof node>(n);
            return replace(n, i, { ...current, sectionLaw: { twist: current.sectionLaw?.twist ?? 0, scale: scaleVal } });
          },
        });
      }
      if (node.mode === 'exact' && openNurbsRail(node.path) && scope?.doc) {
        const saved = scope.doc.nodes?.[i];
        const original = saved?.kind === 'sweep-curve' ? { name: saved.name, path: saved.path } : { name: node.name, path: node.path };
        const originalKey = JSON.stringify(original);
        const openPaths = sweepOpenPathChoices(scope.doc).filter(item => JSON.stringify(item.copied) !== originalKey);
        if (openPaths.length) fields.push({
          kind: 'choice', key: 'sweepOpenPath', label: 'Path (copied)',
          options: [{ value: '', label: original.name + ' (copied)' }, ...openPaths.map(({ value, label }) => ({ value, label }))],
          get: n => {
            const current = self<typeof node>(n), key = JSON.stringify({ name: current.name, path: current.path });
            return key === originalKey ? '' : openPaths.find(item => JSON.stringify(item.copied) === key)?.value ?? '';
          },
          set: (n, value) => {
            const chosen = value === '' ? original : openPaths.find(item => item.value === value)?.copied;
            return chosen ? replace(n, i, { ...self<typeof node>(n), name: chosen.name, path: chosen.path }) : [...n];
          },
        });
      }
      if (!node.guide || !scope?.doc) return fields;
      const available = sweepGuideChoices(scope.doc, node.path);
      const saved = scope.doc.nodes?.[i], original = (saved?.kind === 'sweep-curve' ? saved.guide : undefined) ?? node.guide;
      if (available.length) fields.push({
        kind: 'choice', key: 'sweepGuide', label: 'Section guide',
        options: [{ value: '', label: original.name + ' (copied)' }, ...available.map(({ value, label }) => ({ value, label }))],
        get: n => {
          const guide = JSON.stringify(self<typeof node>(n).guide);
          return guide === JSON.stringify(original) ? '' : available.find(item => JSON.stringify(item.guide) === guide)?.value ?? '';
        },
        set: (n, value) => {
          const guide = value === '' ? original : available.find(item => item.value === value)?.guide;
          return guide ? replace(n, i, { ...self<typeof node>(n), guide }) : [...n];
        },
      });
      return fields;
    }
    case 'sweep':
      out.push(...sketchFields(nodes, node.sketch, '', parameters));
      node.path.forEach((st, k) => {
        const step = (n: ModelNode) => (n as typeof node).path[k], put = (n: ModelNode, s: typeof st) => ({ ...(n as typeof node), path: (n as typeof node).path.map((x, j) => j === k ? s : x) });
        if (st.kind === 'straight') number('run' + k, `Run ${k + 1}`, 'mm', (n, ctx) => ctx.num((step(n) as typeof st).length), (n, v) => put(n, { ...(step(n) as typeof st), length: v }));
        else {
          number('bend' + k, `Bend ${k + 1} radius`, 'mm', (n, ctx) => ctx.num((step(n) as typeof st).radius), (n, v) => {
            const cur = step(n) as typeof st;
            const hasSpec = Boolean(cur.spec ?? (n as typeof node).spec);
            return put(n, { ...cur, radius: v, ...(hasSpec ? { radiusOverride: true } : {}) });
          });
          number('bendAngle' + k, `Bend ${k + 1} angle`, '°', n => (step(n) as typeof st).angle, (n, v) => put(n, { ...(step(n) as typeof st), angle: v }));
          out.push({
            kind: 'choice', key: 'toward' + k, label: `Bend ${k + 1} toward`, options: BEND_TOWARD_OPTIONS,
            get: n => (self<typeof node>(n).path[k] as typeof st).toward, set: (n, v) => replace(n, i, put(self(n), { ...(self<typeof node>(n).path[k] as typeof st), toward: v as typeof st.toward })),
          });
        }
      });
      break;
    case 'loft': {
      const height = smoothLoftHeightField(node, i);
      if (height) out.push(height);
      const angle = smoothLoftTurnAngleField(nodes, i);
      if (angle) {
        out.push(angle);
        const width = smoothLoftTurnWidthField(nodes, i);
        if (width) out.push(width);
      }
      if (hasTriangularTurnSections(nodes, i) || hasExternalScrewSections(nodes, i)
        || hasLineArcScrewSections(nodes, i) || hasLineArcTurnSections(nodes, i)) break;
      out.push(...loftSectionSourceFields(nodes, i, node, parameters));
      if (!node.guides && !angle) node.sections.forEach((sec, k) => {
        out.push(...sketchFields(nodes, sec.sketch, `Section ${k + 1} · `, parameters));
        if (!Object.hasOwn(sec, 'frame')) number('z' + k, `Section ${k + 1} · height`, 'mm', (n, ctx) => ctx.num((n as typeof node).sections[k].z), (n, v) => ({ ...(n as typeof node), sections: (n as typeof node).sections.map((x, j) => j === k && !Object.hasOwn(x, 'frame') && x.frame === undefined ? { ...x, z: v } : x) }));
      });
      if (node.guides) {
        const frame = node.sections[0].frame, second = node.sections[1]?.frame;
        const middleOrigin = frame && second && (node.sections.length === 3 ? second.origin
          : add(frame.origin, scale(sub(second.origin, frame.origin), 0.5)));
        for (const slot of [0, 1] as const) for (const axis of [0, 1] as const) {
          const direction = frame && (axis === 0 ? frame.xAxis : frame.yAxis);
          const coordinate = (point: readonly number[]) => middleOrigin && direction ? dot(sub(point, middleOrigin), direction) : point[axis];
          number(`loftGuideControl${slot}${axis}`, `Guide ${slot + 1} middle ${frame ? 'section ' : ''}${axis === 0 ? 'X' : 'Y'}`, 'mm',
            n => coordinate((n as typeof node).guides![slot].controlPoints[1]),
            (n, value) => {
              const current = n as typeof node, guides = structuredClone(current.guides!);
              const guide = guides[slot], [start, middle, end] = guide.controlPoints;
              const moved = direction ? add(middle, scale(direction, value - coordinate(middle))) : [...middle] as [number, number, number];
              if (!direction) moved[axis] = value;
              const next = { ...guide, controlPoints: [start, moved, end] as const };
              return { ...current, guides: slot === 0 ? [next, guides[1]] : [guides[0], next] };
            });
        }
      }
      if (node.sections.length >= 3 && !node.guide && !node.guides && node.sections.every(section => section.frame === undefined))
        out.push({ kind: 'toggle', key: 'smooth', label: 'Smooth', get: n => !!self<typeof node>(n).smooth, set: (n, v) => replace(n, i, { ...self<typeof node>(n), smooth: v }) });
      if (node.guide?.kind === 'nurbs' && node.sections.every(section => section.frame === undefined) && scope?.doc?.direct) {
        const source = scope.doc;
        const available = source.direct?.objects.flatMap(object => {
          if (object.hidden) return [];
          const copied = copyLoftGuide(source, object.id);
          return copied.ok && copied.guide.kind === 'nurbs' ? [{ value: object.id, label: copied.name, guide: copied.guide }] : [];
        }) ?? [];
        if (available.length) {
          const original = scope.originalLoft?.guide?.kind === 'nurbs' ? scope.originalLoft.guide : node.guide;
          const same = (a: typeof original, b: typeof original) => JSON.stringify(a) === JSON.stringify(b);
          out.push({
            kind: 'choice', key: 'loftGuide', label: 'Guide (copied)',
            options: [{ value: '', label: 'Current copied guide' }, ...available.map(({ value, label }) => ({ value, label }))],
            get: n => {
              const guide = self<typeof node>(n).guide;
              return guide?.kind === 'nurbs' && !same(guide, original) ? available.find(item => same(guide, item.guide))?.value ?? '' : '';
            },
            set: (n, value) => {
              const guide = value === '' ? original : available.find(item => item.value === value)?.guide;
              if (!guide) return [...n];
              const current = self<typeof node>(n);
              if (current.guide?.kind === 'nurbs' && same(guide, current.guide)) return [...n];
              return replace(n, i, { ...current, guide });
            },
          });
        }
      }
      break;
    }
    default:
      return (
        editFieldsCoreHolesAndFinishes(nodes, i, scope, parameters) ??
        editFieldsCorePatternsAndPlastic(nodes, i, scope, parameters) ??
        editFieldsCoreSurfaces(nodes, i, scope, parameters) ??
        out
      );
  }
  return out;
}
