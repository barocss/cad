/**
 * Headless JSX-to-CadPartDocument compiler and evaluator.
 *
 * Walks React elements directly in pure JavaScript (Node, Web Workers, AI
 * sandboxes) without any DOM, jsdom, or react-dom dependency, producing a
 * canonical `@barocss/cad` `CadPartDocument` and evaluating it into exact B-rep
 * geometry via `evaluateCadPart`.
 */
import * as React from 'react';
import {
  evaluateCadPart,
  reevaluate,
  resolveCadPartDim,
  tessellateBrep,
  type CadPartAxis,
  type CadPartDim,
  type CadPartDocument,
  type CadPartEvaluationOptions,
  type CadPartFeature,
  type CadPartLoftSection,
  type CadPartLoopSegment,
  type CadPartSketchPlane,
  type CadPartSnapshot,
  type CadPartSweepStep,
  type LoftInput,
  type LoftSectionFrame,
} from '@barocss/cad';
import {
  brepSelection,
  isParam,
  type BodyQuery,
  type Direction,
} from '@barocss/cad/api';
import {
  DSL_KIND,
  type ArcSegmentProps,
  type BoxProps,
  type CadDslComponent,
  type CadDslNodeKind,
  type CadDslPoint2,
  type CadDslPoint3,
  type CadEdgeSelector,
  type CadFaceSelector,
  type CadMirrorPlane,
  type CadSweepCurveMode,
  type CadSweepCurvePath,
  type CadSweepFrameLaw,
  type CadSweepSectionLaw,
  type ChamferProps,
  type CircleProps,
  type CircularPatternProps,
  type CylinderProps,
  type DifferenceProps,
  type DraftProps,
  type ExtrudeProps,
  type FilletProps,
  type HoleProps,
  type IntersectProps,
  type LinearPatternProps,
  type LineSegmentProps,
  type LoftProps,
  type LoftSectionProps,
  type LoopProps,
  type MirrorProps,
  type OuterProps,
  type PartProps,
  type PolygonProps,
  type ProfileProps,
  type RectangleProps,
  type RevolveProps,
  type RibProps,
  type RotateProps,
  type ShellProps,
  type SplitProps,
  type SweepProps,
  type TargetProps,
  type ToolsProps,
  type TranslateProps,
  type UnionProps,
  type VoidsProps,
} from './dsl-components.js';

export type CadDslErrorCode =
  | 'INVALID_ELEMENT'
  | 'UNSUPPORTED_ELEMENT'
  | 'INVALID_PARAMETER'
  | 'CARDINALITY'
  | 'TYPE'
  | 'DUPLICATE_ID'
  | 'EXCLUSIVE_INPUT'
  | 'EMPTY_SELECTION'
  | 'RECURSION_LIMIT';

export class CadDslError extends Error {
  readonly code: CadDslErrorCode;
  constructor(code: CadDslErrorCode, message: string) {
    super(message);
    this.name = 'CadDslError';
    this.code = code;
  }
}

const VALID_ID = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const MAX_EXPANSION_DEPTH = 128;
const CARDINAL_DIRECTIONS = new Set<string>(['+x', '-x', '+y', '-y', '+z', '-z']);
const REACT_MEMO_TYPE = Symbol.for('react.memo');
const REACT_FORWARD_REF_TYPE = Symbol.for('react.forward_ref');

interface ResolvedDslElement {
  readonly kind: CadDslNodeKind;
  readonly props: Record<string, unknown>;
}

type SketchProfileData =
  | { readonly profile: 'rectangle'; readonly min: CadDslPoint2; readonly max: CadDslPoint2 }
  | { readonly profile: 'circle'; readonly center: CadDslPoint2; readonly radius: CadPartDim }
  | { readonly profile: 'polygon'; readonly points: readonly CadDslPoint2[] }
  | { readonly profile: 'loop'; readonly segments: readonly CadPartLoopSegment[] };

interface SketchSpec {
  readonly data: SketchProfileData;
  readonly plane?: CadPartSketchPlane;
  readonly holes?: readonly (readonly CadPartLoopSegment[])[];
  readonly explicitId?: string;
}

function fail(code: CadDslErrorCode, message: string): never {
  throw new CadDslError(code, message);
}

function isCardinalDirection(value: string): value is Direction {
  return CARDINAL_DIRECTIONS.has(value);
}

function dslKindOf(type: unknown): CadDslNodeKind | null {
  if (typeof type === 'function' && DSL_KIND in type) {
    return (type as CadDslComponent<unknown>)[DSL_KIND];
  }
  return null;
}

function expandNodes(node: React.ReactNode, depth = 0): ResolvedDslElement[] {
  if (depth > MAX_EXPANSION_DEPTH) {
    fail('RECURSION_LIMIT', `JSX component expansion exceeded maximum depth (${MAX_EXPANSION_DEPTH})`);
  }
  if (node === null || node === undefined || typeof node === 'boolean') {
    return [];
  }
  if (Array.isArray(node)) {
    const out: ResolvedDslElement[] = [];
    for (const item of node) {
      out.push(...expandNodes(item, depth + 1));
    }
    return out;
  }
  if (!React.isValidElement(node)) {
    fail('INVALID_ELEMENT', `Expected a CAD JSX element, received ${typeof node}`);
  }
  const type = node.type as unknown;
  const props = (node.props ?? {}) as Record<string, unknown>;

  if (type === React.Fragment) {
    return expandNodes(props.children as React.ReactNode, depth + 1);
  }

  const kind = dslKindOf(type);
  if (kind !== null) {
    return [{ kind, props }];
  }

  if (typeof type === 'function') {
    const proto = (type as { prototype?: { isReactComponent?: unknown } }).prototype;
    if (proto && proto.isReactComponent) {
      fail('UNSUPPORTED_ELEMENT', 'Class components are not supported in headless CAD DSL; use function components');
    }
    const rendered = (type as (p: Record<string, unknown>) => React.ReactNode)(props);
    return expandNodes(rendered, depth + 1);
  }

  if (type && typeof type === 'object' && '$$typeof' in type) {
    const marker = (type as { $$typeof?: symbol }).$$typeof;
    if (marker === REACT_MEMO_TYPE && 'type' in type) {
      const inner = (type as { type: unknown }).type;
      return expandNodes(React.createElement(inner as React.ElementType, props), depth + 1);
    }
    if (marker === REACT_FORWARD_REF_TYPE && 'render' in type && typeof (type as { render?: unknown }).render === 'function') {
      const rendered = (type as { render: (p: Record<string, unknown>, ref: null) => React.ReactNode }).render(props, null);
      return expandNodes(rendered, depth + 1);
    }
  }

  fail('UNSUPPORTED_ELEMENT', `Unsupported JSX element type in headless CAD DSL: ${String(type)}`);
}

class DslCompilerSession {
  private readonly parameters: Record<string, number> = {};
  private readonly features: CadPartFeature[] = [];
  private readonly usedIds = new Set<string>();
  private readonly counters = new Map<string, number>();
  private lastSnapshot: CadPartSnapshot | null = null;

  constructor(parameters?: Readonly<Record<string, number>>) {
    if (parameters !== undefined) {
      if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
        fail('INVALID_PARAMETER', 'Part parameters must be a plain record of finite numbers');
      }
      for (const [name, value] of Object.entries(parameters)) {
        if (!VALID_ID.test(name)) {
          fail('INVALID_PARAMETER', `Invalid parameter name "${name}"`);
        }
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          fail('INVALID_PARAMETER', `Parameter "${name}" must be a finite number`);
        }
        this.parameters[name] = value;
      }
    }
  }

  private allocateId(prefix: string, explicitId?: string): string {
    if (explicitId !== undefined) {
      if (typeof explicitId !== 'string' || !VALID_ID.test(explicitId)) {
        fail('INVALID_PARAMETER', `Invalid feature id "${String(explicitId)}"`);
      }
      if (this.usedIds.has(explicitId)) {
        fail('DUPLICATE_ID', `Duplicate feature id "${explicitId}"`);
      }
      this.usedIds.add(explicitId);
      return explicitId;
    }
    let next = (this.counters.get(prefix) ?? 0) + 1;
    while (this.usedIds.has(`${prefix}${next}`)) {
      next++;
    }
    this.counters.set(prefix, next);
    const id = `${prefix}${next}`;
    this.usedIds.add(id);
    return id;
  }

  private emit(feature: CadPartFeature): string {
    this.features.push(feature);
    return feature.id;
  }

  private checkDim(value: unknown, label: string, positive = false): CadPartDim {
    if (isParam(value)) {
      if (!VALID_ID.test(value.parameter)) {
        fail('INVALID_PARAMETER', `${label}: invalid parameter name "${value.parameter}"`);
      }
      if (!Object.hasOwn(this.parameters, value.parameter)) {
        fail('INVALID_PARAMETER', `${label}: unknown parameter "${value.parameter}" (declare it on <Part parameters={{ ... }}>)`);
      }
      const resolved = this.parameters[value.parameter];
      if (positive && !(resolved > 0)) {
        fail('INVALID_PARAMETER', `${label}: parameter "${value.parameter}" must be positive`);
      }
      return { parameter: value.parameter };
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      fail('INVALID_PARAMETER', `${label} must be a finite number or parameter reference`);
    }
    if (positive && !(value > 0)) {
      fail('INVALID_PARAMETER', `${label} must be positive`);
    }
    return value;
  }

  private numericValue(dim: CadPartDim): number {
    return resolveCadPartDim(dim, this.parameters) ?? NaN;
  }

  private checkPoint2(value: unknown, label: string): CadDslPoint2 {
    if (!Array.isArray(value) || value.length !== 2) {
      fail('INVALID_PARAMETER', `${label} must be a 2-tuple [x, y]`);
    }
    return [this.checkDim(value[0], `${label}[0]`), this.checkDim(value[1], `${label}[1]`)];
  }

  private checkPoint3(value: unknown, label: string): CadDslPoint3 {
    if (!Array.isArray(value) || value.length !== 3) {
      fail('INVALID_PARAMETER', `${label} must be a 3-tuple [x, y, z]`);
    }
    return [
      this.checkDim(value[0], `${label}[0]`),
      this.checkDim(value[1], `${label}[1]`),
      this.checkDim(value[2], `${label}[2]`),
    ];
  }

  private checkAxis(value: unknown, label: string): CadPartAxis {
    if (value !== 'x' && value !== 'y' && value !== 'z') {
      fail('INVALID_PARAMETER', `${label} must be 'x', 'y', or 'z'`);
    }
    return value;
  }

  private checkPositiveInt(value: unknown, label: string, min: number): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
      fail('INVALID_PARAMETER', `${label} must be an integer >= ${min}`);
    }
    return value;
  }

  private singleChild(children: React.ReactNode, label: string): ResolvedDslElement {
    const items = expandNodes(children);
    if (items.length !== 1) {
      fail('CARDINALITY', `${label} requires exactly one child, received ${items.length}`);
    }
    return items[0];
  }

  private profileToLoop(spec: SketchSpec): readonly CadPartLoopSegment[] {
    if (spec.holes?.length) {
      fail('TYPE', 'Void profile cannot itself contain nested voids');
    }
    const data = spec.data;
    switch (data.profile) {
      case 'rectangle': {
        const [x0, y0] = data.min;
        const [x1, y1] = data.max;
        return [
          { kind: 'line', start: [x0, y0] },
          { kind: 'line', start: [x1, y0] },
          { kind: 'line', start: [x1, y1] },
          { kind: 'line', start: [x0, y1] },
        ];
      }
      case 'circle': {
        const cx = this.numericValue(data.center[0]);
        const cy = this.numericValue(data.center[1]);
        const r = this.numericValue(data.radius);
        return [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }];
      }
      case 'polygon':
        return data.points.map(start => ({ kind: 'line', start }));
      case 'loop':
        return data.segments;
    }
  }

  private readProfile(el: ResolvedDslElement): SketchSpec {
    switch (el.kind) {
      case 'rectangle': {
        const p = el.props as unknown as RectangleProps;
        const min = this.checkPoint2(p.min, 'Rectangle.min');
        const max = this.checkPoint2(p.max, 'Rectangle.max');
        if (!(this.numericValue(max[0]) > this.numericValue(min[0]) && this.numericValue(max[1]) > this.numericValue(min[1]))) {
          fail('INVALID_PARAMETER', 'Rectangle requires max > min on both axes');
        }
        return {
          data: { profile: 'rectangle', min, max },
          ...(p.plane ? { plane: p.plane } : {}),
          ...(p.id !== undefined ? { explicitId: p.id } : {}),
        };
      }
      case 'circle': {
        const p = el.props as unknown as CircleProps;
        const center = this.checkPoint2(p.center, 'Circle.center');
        const radius = this.checkDim(p.radius, 'Circle.radius', true);
        return {
          data: { profile: 'circle', center, radius },
          ...(p.plane ? { plane: p.plane } : {}),
          ...(p.id !== undefined ? { explicitId: p.id } : {}),
        };
      }
      case 'polygon': {
        const p = el.props as unknown as PolygonProps;
        if (!Array.isArray(p.points) || p.points.length < 3) {
          fail('INVALID_PARAMETER', 'Polygon requires at least 3 points');
        }
        const points = p.points.map((pt, i) => this.checkPoint2(pt, `Polygon.points[${i}]`));
        return {
          data: { profile: 'polygon', points },
          ...(p.plane ? { plane: p.plane } : {}),
          ...(p.id !== undefined ? { explicitId: p.id } : {}),
        };
      }
      case 'loop': {
        const p = el.props as unknown as LoopProps;
        const hasSegments = p.segments !== undefined;
        const childElements = expandNodes(p.children);
        const hasChildren = childElements.length > 0;
        if (hasSegments && hasChildren) {
          fail('EXCLUSIVE_INPUT', 'Loop accepts either segments prop or segment children, not both');
        }
        let segments: CadPartLoopSegment[];
        if (hasSegments) {
          if (!Array.isArray(p.segments) || p.segments.length < 1) {
            fail('INVALID_PARAMETER', 'Loop.segments requires at least 1 segment');
          }
          segments = p.segments.map((seg, i) => {
            if (seg.kind === 'line') {
              return { kind: 'line', start: this.checkPoint2(seg.start, `Loop.segments[${i}].start`) };
            }
            if (seg.kind === 'arc') {
              if (seg.direction !== 'ccw' && seg.direction !== 'cw') {
                fail('INVALID_PARAMETER', `Loop.segments[${i}].direction must be 'ccw' or 'cw'`);
              }
              return {
                kind: 'arc',
                start: this.checkPoint2(seg.start, `Loop.segments[${i}].start`),
                center: this.checkPoint2(seg.center, `Loop.segments[${i}].center`),
                direction: seg.direction,
              };
            }
            fail('TYPE', `Unsupported loop segment kind at index ${i}`);
          });
        } else {
          if (childElements.length < 1) {
            fail('CARDINALITY', 'Loop requires at least one LineSegment or ArcSegment child');
          }
          segments = childElements.map((child, i) => {
            if (child.kind === 'line-segment') {
              const seg = child.props as unknown as LineSegmentProps;
              return { kind: 'line', start: this.checkPoint2(seg.start, `LineSegment[${i}].start`) };
            }
            if (child.kind === 'arc-segment') {
              const seg = child.props as unknown as ArcSegmentProps;
              if (seg.direction !== 'ccw' && seg.direction !== 'cw') {
                fail('INVALID_PARAMETER', `ArcSegment[${i}].direction must be 'ccw' or 'cw'`);
              }
              return {
                kind: 'arc',
                start: this.checkPoint2(seg.start, `ArcSegment[${i}].start`),
                center: this.checkPoint2(seg.center, `ArcSegment[${i}].center`),
                direction: seg.direction,
              };
            }
            fail('TYPE', `Loop accepts LineSegment and ArcSegment children only, received ${child.kind}`);
          });
        }
        return {
          data: { profile: 'loop', segments },
          ...(p.plane ? { plane: p.plane } : {}),
          ...(p.id !== undefined ? { explicitId: p.id } : {}),
        };
      }
      case 'profile': {
        const p = el.props as unknown as ProfileProps;
        const slots = expandNodes(p.children);
        const outers = slots.filter(s => s.kind === 'outer');
        const voids = slots.filter(s => s.kind === 'voids');
        if (outers.length !== 1 || voids.length > 1 || slots.length !== 1 + voids.length) {
          fail('CARDINALITY', 'Profile requires exactly one <Outer> and at most one <Voids> child');
        }
        const outerProps = outers[0].props as unknown as OuterProps;
        const outerSpec = this.readProfile(this.singleChild(outerProps.children, 'Outer'));
        const holes: (readonly CadPartLoopSegment[])[] = [];
        if (voids.length === 1) {
          const voidsProps = voids[0].props as unknown as VoidsProps;
          const voidChildren = expandNodes(voidsProps.children);
          if (voidChildren.length < 1) {
            fail('CARDINALITY', 'Voids requires at least one closed profile child');
          }
          for (const vc of voidChildren) {
            holes.push(this.profileToLoop(this.readProfile(vc)));
          }
        }
        return {
          data: outerSpec.data,
          ...(p.plane ?? outerSpec.plane ? { plane: p.plane ?? outerSpec.plane } : {}),
          ...(holes.length ? { holes } : {}),
          ...(p.id !== undefined ? { explicitId: p.id } : {}),
        };
      }
      default:
        fail('TYPE', `Expected a closed profile element (Rectangle, Circle, Polygon, Loop, Profile), received ${el.kind}`);
    }
  }

  private emitSketch(spec: SketchSpec): string {
    const id = this.allocateId('sketch', spec.explicitId);
    const feature: CadPartFeature = {
      id,
      kind: 'sketch',
      ...spec.data,
      ...(spec.plane ? { plane: spec.plane } : {}),
      ...(spec.holes?.length ? { holes: spec.holes } : {}),
    };
    return this.emit(feature);
  }

  private buildCurrentDocument(): CadPartDocument {
    return {
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: { ...this.parameters },
      features: [...this.features],
    };
  }

  private queryTarget(targetId: string): BodyQuery {
    const doc = this.buildCurrentDocument();
    const snapshot = this.lastSnapshot
      ? reevaluate(this.lastSnapshot, { document: doc })
      : evaluateCadPart(doc);
    this.lastSnapshot = snapshot;
    const output = snapshot.outputs.find(o => o.id === targetId);
    if (!output) {
      const multi = snapshot.outputs.filter(o => o.feature === targetId);
      if (multi.length > 1) {
        fail(
          'CARDINALITY',
          `Target feature "${targetId}" produced ${multi.length} bodies (${multi.map(o => o.id).join(', ')}); single-body selection requires a single solid target`,
        );
      }
      fail('EMPTY_SELECTION', `Target feature "${targetId}" produced no output body for selection`);
    }
    return brepSelection(output.brep, tessellateBrep(output.brep));
  }

  private checkFiniteTuple3(value: unknown, label: string): readonly [number, number, number] {
    if (!Array.isArray(value) || value.length !== 3) {
      fail('INVALID_PARAMETER', `${label} must be a 3-tuple of finite numbers`);
    }
    const coords = value.map((v, i) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        fail('INVALID_PARAMETER', `${label}[${i}] must be a finite number`);
      }
      return v;
    });
    return [coords[0], coords[1], coords[2]];
  }

  private checkNonZeroTuple3(value: unknown, label: string): readonly [number, number, number] {
    const vec = this.checkFiniteTuple3(value, label);
    if (!(Math.hypot(vec[0], vec[1], vec[2]) > 1e-12)) {
      fail('INVALID_PARAMETER', `${label} must be a nonzero 3D vector`);
    }
    return vec;
  }

  private checkDraftPull(
    value: unknown,
    label: string,
  ): { readonly value: CadPartAxis | '-x' | '-y' | '-z' | readonly [number, number, number]; readonly isVector: boolean } {
    if (typeof value === 'string') {
      if (value === 'x' || value === 'y' || value === 'z' || value === '-x' || value === '-y' || value === '-z') {
        return { value, isVector: false };
      }
      if (value === '+x' || value === '+y' || value === '+z') {
        return { value: value.slice(1) as CadPartAxis, isVector: false };
      }
      fail('INVALID_PARAMETER', `${label} must be 'x', 'y', 'z', '+x', '-x', '+y', '-y', '+z', '-z', or a nonzero 3D vector`);
    }
    if (Array.isArray(value)) {
      return { value: this.checkNonZeroTuple3(value, label), isVector: true };
    }
    fail('INVALID_PARAMETER', `${label} must be a cardinal axis/direction or a nonzero 3D vector`);
  }

  private checkNurbsCurvePath(value: unknown, label: string): CadSweepCurvePath {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      fail('INVALID_PARAMETER', `${label} must be a NURBS curve { degree, knots, controlPoints, weights }`);
    }
    const raw = value as Record<string, unknown>;
    const degree = this.checkPositiveInt(raw.degree, `${label}.degree`, 1);
    if (!Array.isArray(raw.knots) || raw.knots.length === 0 || !raw.knots.every(k => typeof k === 'number' && Number.isFinite(k))) {
      fail('INVALID_PARAMETER', `${label}.knots must be a non-empty array of finite numbers`);
    }
    if (!Array.isArray(raw.controlPoints) || raw.controlPoints.length < degree + 1) {
      fail('INVALID_PARAMETER', `${label}.controlPoints must contain at least degree + 1 (${degree + 1}) 3D points`);
    }
    const controlPoints = raw.controlPoints.map((pt, i) => this.checkFiniteTuple3(pt, `${label}.controlPoints[${i}]`));
    if (
      !Array.isArray(raw.weights)
      || raw.weights.length !== controlPoints.length
      || !raw.weights.every(w => typeof w === 'number' && Number.isFinite(w) && w > 0)
    ) {
      fail('INVALID_PARAMETER', `${label}.weights must match controlPoints length with positive finite numbers`);
    }
    return {
      degree,
      knots: [...raw.knots],
      controlPoints,
      weights: [...raw.weights],
    };
  }

  private checkLoftSectionFrame(value: unknown, label: string): LoftSectionFrame {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      fail('INVALID_PARAMETER', `${label} must be an object { origin, xAxis, yAxis }`);
    }
    const raw = value as Record<string, unknown>;
    return {
      origin: this.checkFiniteTuple3(raw.origin, `${label}.origin`),
      xAxis: this.checkNonZeroTuple3(raw.xAxis, `${label}.xAxis`),
      yAxis: this.checkNonZeroTuple3(raw.yAxis, `${label}.yAxis`),
    };
  }

  private checkLoftGuide(value: unknown, label: string): NonNullable<LoftInput['guide']> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      fail('INVALID_PARAMETER', `${label} must be a quadratic-bezier, cubic-bezier, or nurbs guide object`);
    }
    const raw = value as Record<string, unknown>;
    if (raw.kind === 'quadratic-bezier') {
      if (!Array.isArray(raw.controlPoints) || raw.controlPoints.length !== 3) {
        fail('INVALID_PARAMETER', `${label}.controlPoints must contain 3 3D points for quadratic-bezier`);
      }
      return {
        kind: 'quadratic-bezier',
        controlPoints: [
          this.checkFiniteTuple3(raw.controlPoints[0], `${label}.controlPoints[0]`),
          this.checkFiniteTuple3(raw.controlPoints[1], `${label}.controlPoints[1]`),
          this.checkFiniteTuple3(raw.controlPoints[2], `${label}.controlPoints[2]`),
        ],
      };
    }
    if (raw.kind === 'cubic-bezier') {
      if (!Array.isArray(raw.controlPoints) || raw.controlPoints.length !== 4) {
        fail('INVALID_PARAMETER', `${label}.controlPoints must contain 4 3D points for cubic-bezier`);
      }
      return {
        kind: 'cubic-bezier',
        controlPoints: [
          this.checkFiniteTuple3(raw.controlPoints[0], `${label}.controlPoints[0]`),
          this.checkFiniteTuple3(raw.controlPoints[1], `${label}.controlPoints[1]`),
          this.checkFiniteTuple3(raw.controlPoints[2], `${label}.controlPoints[2]`),
          this.checkFiniteTuple3(raw.controlPoints[3], `${label}.controlPoints[3]`),
        ],
      };
    }
    if (raw.kind === 'nurbs') {
      const degree = this.checkPositiveInt(raw.degree, `${label}.degree`, 1);
      if (!Array.isArray(raw.knots) || raw.knots.length === 0 || !raw.knots.every(k => typeof k === 'number' && Number.isFinite(k))) {
        fail('INVALID_PARAMETER', `${label}.knots must be a non-empty array of finite numbers`);
      }
      if (!Array.isArray(raw.controlPoints) || raw.controlPoints.length < degree + 1) {
        fail('INVALID_PARAMETER', `${label}.controlPoints must contain at least degree + 1 (${degree + 1}) 3D points`);
      }
      return {
        kind: 'nurbs',
        degree,
        knots: [...raw.knots],
        controlPoints: raw.controlPoints.map((pt, i) => this.checkFiniteTuple3(pt, `${label}.controlPoints[${i}]`)),
      };
    }
    fail('INVALID_PARAMETER', `${label}.kind must be 'quadratic-bezier', 'cubic-bezier', or 'nurbs'`);
  }

  private resolveFaces(
    targetId: string,
    label: string,
    faces: readonly string[] | undefined,
    selector: CadFaceSelector | undefined,
    select: ((query: BodyQuery) => readonly string[]) | undefined,
  ): readonly string[] {
    const specified = [faces !== undefined, selector !== undefined, select !== undefined].filter(Boolean).length;
    if (specified > 1) {
      fail('EXCLUSIVE_INPUT', `${label} accepts only one of faces, selector, or select`);
    }
    if (specified === 0) {
      fail('INVALID_PARAMETER', `${label} requires one of faces, selector, or select`);
    }

    if (faces !== undefined) {
      if (!Array.isArray(faces) || faces.length === 0 || !faces.every(f => typeof f === 'string' && f.length > 0)) {
        fail('INVALID_PARAMETER', `${label}.faces must be a non-empty array of persistent face names`);
      }
      if (faces.length > 64) {
        fail('INVALID_PARAMETER', `${label}.faces accepts at most 64 face names`);
      }
      if (new Set(faces).size !== faces.length) {
        fail('INVALID_PARAMETER', `${label}.faces must not contain duplicate face names`);
      }
      return [...faces];
    }

    const query = this.queryTarget(targetId);

    if (select !== undefined) {
      if (typeof select !== 'function') {
        fail('INVALID_PARAMETER', `${label}.select must be a function receiving BodyQuery`);
      }
      const raw = select(query);
      if (!Array.isArray(raw) || !raw.every(f => typeof f === 'string' && f.length > 0)) {
        fail('INVALID_PARAMETER', `${label}.select must return an array of valid face names`);
      }
      const names = [...new Set(raw)];
      if (names.length === 0) {
        fail('EMPTY_SELECTION', `${label}.select matched no faces on target "${targetId}"`);
      }
      if (names.length > 64) {
        fail('INVALID_PARAMETER', `${label}.select matched more than 64 faces on target "${targetId}"`);
      }
      return names;
    }

    const sel = selector!;
    if (!sel || typeof sel !== 'object' || Array.isArray(sel)) {
      fail('INVALID_PARAMETER', `${label}.selector must be a plain face selector object`);
    }
    if (sel.planar === true && sel.curved === true) {
      fail('EXCLUSIVE_INPUT', `${label}.selector cannot set both planar and curved`);
    }

    let faceQuery = query.faces();
    if (sel.facing !== undefined) {
      const directions = Array.isArray(sel.facing) ? sel.facing : [sel.facing];
      if (directions.length === 0) {
        fail('INVALID_PARAMETER', `${label}.selector.facing must specify at least one cardinal direction`);
      }
      const matchedByDirection = new Set<string>();
      for (const dir of directions) {
        if (typeof dir !== 'string' || !isCardinalDirection(dir)) {
          fail('INVALID_PARAMETER', `${label}.selector.facing direction must be one of +x, -x, +y, -y, +z, -z; got ${String(dir)}`);
        }
        for (const name of query.faces().facing(dir).names()) {
          matchedByDirection.add(name);
        }
      }
      faceQuery = faceQuery.where(face => matchedByDirection.has(face.name));
    }
    if (sel.planar === true) faceQuery = faceQuery.planar();
    if (sel.curved === true) faceQuery = faceQuery.curved();
    if (sel.sortBy !== undefined) faceQuery = faceQuery.sortBy(this.checkAxis(sel.sortBy, `${label}.selector.sortBy`));
    if (sel.first !== undefined) faceQuery = faceQuery.first(this.checkPositiveInt(sel.first, `${label}.selector.first`, 1));
    if (sel.last !== undefined) faceQuery = faceQuery.last(this.checkPositiveInt(sel.last, `${label}.selector.last`, 1));

    const names = [...new Set(faceQuery.names())];
    if (names.length === 0) {
      fail('EMPTY_SELECTION', `${label}.selector matched no faces on target "${targetId}"`);
    }
    if (names.length > 64) {
      fail('INVALID_PARAMETER', `${label}.selector matched more than 64 faces on target "${targetId}"`);
    }
    return names;
  }

  private resolveEdges(
    targetId: string,
    label: string,
    edges: readonly string[] | 'all' | undefined,
    selector: CadEdgeSelector | undefined,
    select: ((query: BodyQuery) => readonly string[]) | undefined,
  ): readonly string[] {
    const specified = [edges !== undefined, selector !== undefined, select !== undefined].filter(Boolean).length;
    if (specified > 1) {
      fail('EXCLUSIVE_INPUT', `${label} accepts only one of edges, selector, or select`);
    }

    if (Array.isArray(edges)) {
      if (edges.length === 0 || !edges.every(e => typeof e === 'string' && e.length > 0)) {
        fail('INVALID_PARAMETER', `${label}.edges must be a non-empty array of edge names`);
      }
      return [...edges];
    }

    const query = this.queryTarget(targetId);

    if (select !== undefined) {
      const names = [...new Set(select(query))];
      if (names.length === 0 || !names.every(e => typeof e === 'string' && e.length > 0)) {
        fail('EMPTY_SELECTION', `${label}.select matched no edges on target "${targetId}"`);
      }
      return names;
    }

    if (edges === 'all' || (edges === undefined && selector === undefined)) {
      const names = [...new Set(query.edges().names())];
      if (names.length === 0) {
        fail('EMPTY_SELECTION', `${label} found no edges on target "${targetId}"`);
      }
      return names;
    }

    const sel = selector!;
    let edgeQuery = sel.onFace !== undefined
      ? (isCardinalDirection(sel.onFace)
        ? query.faces().facing(sel.onFace).edges()
        : query.edges().on(sel.onFace))
      : query.edges();

    if (sel.straight === true) edgeQuery = edgeQuery.straight();
    if (sel.curved === true) edgeQuery = edgeQuery.curved();
    if (sel.along !== undefined) edgeQuery = edgeQuery.along(this.checkAxis(sel.along, `${label}.selector.along`));
    if (sel.sortBy !== undefined) edgeQuery = edgeQuery.sortBy(this.checkAxis(sel.sortBy, `${label}.selector.sortBy`));
    if (sel.first !== undefined) edgeQuery = edgeQuery.first(this.checkPositiveInt(sel.first, `${label}.selector.first`, 1));
    if (sel.last !== undefined) edgeQuery = edgeQuery.last(this.checkPositiveInt(sel.last, `${label}.selector.last`, 1));

    const names = [...new Set(edgeQuery.names())];
    if (names.length === 0) {
      fail('EMPTY_SELECTION', `${label}.selector matched no edges on target "${targetId}"`);
    }
    return names;
  }

  private resolveShellOpenFaces(
    targetId: string,
    open: readonly string[] | undefined,
    openFaces: readonly Direction[] | undefined,
    select: ((query: BodyQuery) => readonly string[]) | undefined,
  ): readonly string[] | undefined {
    const specified = [open !== undefined, openFaces !== undefined, select !== undefined].filter(Boolean).length;
    if (specified > 1) {
      fail('EXCLUSIVE_INPUT', 'Shell accepts only one of open, openFaces, or select');
    }
    if (open !== undefined) {
      if (!Array.isArray(open) || !open.every(f => typeof f === 'string' && f.length > 0)) {
        fail('INVALID_PARAMETER', 'Shell.open must be an array of persistent face names');
      }
      return open.length > 0 ? [...open] : undefined;
    }
    if (openFaces !== undefined) {
      if (!Array.isArray(openFaces)) {
        fail('INVALID_PARAMETER', 'Shell.openFaces must be an array of cardinal directions');
      }
      if (openFaces.length === 0) return undefined;
      const query = this.queryTarget(targetId);
      const names = new Set<string>();
      for (const dir of openFaces) {
        if (typeof dir !== 'string' || !isCardinalDirection(dir)) {
          fail('INVALID_PARAMETER', `Shell.openFaces direction must be one of +x, -x, +y, -y, +z, -z; got ${String(dir)}`);
        }
        const matched = query.faces().facing(dir).names();
        if (matched.length === 0) {
          fail('EMPTY_SELECTION', `Shell.openFaces matched no faces facing ${dir} on target "${targetId}"`);
        }
        for (const name of matched) names.add(name);
      }
      return [...names];
    }
    if (select !== undefined) {
      const query = this.queryTarget(targetId);
      const names = [...new Set(select(query))];
      if (!names.every(f => typeof f === 'string' && f.length > 0)) {
        fail('INVALID_PARAMETER', 'Shell.select must return valid face names');
      }
      return names.length > 0 ? names : undefined;
    }
    return undefined;
  }

  lowerSolid(el: ResolvedDslElement): string {
    switch (el.kind) {
      case 'box': {
        const p = el.props as unknown as BoxProps;
        const width = this.checkDim(p.width, 'Box.width', true);
        const depth = this.checkDim(p.depth, 'Box.depth', true);
        const height = this.checkDim(p.height, 'Box.height', true);
        const [ox, oy, oz] = p.origin !== undefined
          ? this.checkPoint3(p.origin, 'Box.origin')
          : [
            this.checkDim(p.x ?? 0, 'Box.x'),
            this.checkDim(p.y ?? 0, 'Box.y'),
            this.checkDim(p.z ?? 0, 'Box.z'),
          ] as const;

        if (p.centered) {
          const w = this.numericValue(width);
          const d = this.numericValue(depth);
          const h = this.numericValue(height);
          const x = this.numericValue(ox);
          const y = this.numericValue(oy);
          const z = this.numericValue(oz);
          const sketchId = this.allocateId('sketch');
          this.emit({
            id: sketchId,
            kind: 'sketch',
            profile: 'rectangle',
            min: [x - w / 2, y - d / 2],
            max: [x + w / 2, y + d / 2],
            ...(p.plane ? { plane: p.plane } : {}),
          });
          const solidId = this.allocateId('box', p.id);
          const from = z - h / 2;
          return this.emit({
            id: solidId,
            kind: 'extrude',
            sketch: sketchId,
            height,
            ...(from !== 0 ? { from } : {}),
          });
        }

        const oxZero = !isParam(ox) && ox === 0;
        const oyZero = !isParam(oy) && oy === 0;
        const ozZero = !isParam(oz) && oz === 0;
        const needsPostTranslate = (!oxZero && (isParam(ox) || isParam(width))) || (!oyZero && (isParam(oy) || isParam(depth)));

        const sketchId = this.allocateId('sketch');
        if (needsPostTranslate) {
          this.emit({
            id: sketchId,
            kind: 'sketch',
            profile: 'rectangle',
            min: [0, 0],
            max: [width, depth],
            ...(p.plane ? { plane: p.plane } : {}),
          });
          const extId = this.allocateId('extrude');
          this.emit({
            id: extId,
            kind: 'extrude',
            sketch: sketchId,
            height,
            ...(!ozZero ? { from: oz } : {}),
          });
          const finalId = this.allocateId('box', p.id);
          return this.emit({
            id: finalId,
            kind: 'translate',
            target: extId,
            offset: [ox, oy, 0],
          });
        }

        const minX = oxZero ? 0 : (ox as number);
        const minY = oyZero ? 0 : (oy as number);
        const maxX: CadPartDim = oxZero ? width : (minX + (width as number));
        const maxY: CadPartDim = oyZero ? depth : (minY + (depth as number));
        this.emit({
          id: sketchId,
          kind: 'sketch',
          profile: 'rectangle',
          min: [minX, minY],
          max: [maxX, maxY],
          ...(p.plane ? { plane: p.plane } : {}),
        });
        const solidId = this.allocateId('box', p.id);
        return this.emit({
          id: solidId,
          kind: 'extrude',
          sketch: sketchId,
          height,
          ...(!ozZero ? { from: oz } : {}),
        });
      }

      case 'cylinder': {
        const p = el.props as unknown as CylinderProps;
        const radius = this.checkDim(p.radius, 'Cylinder.radius', true);
        const height = this.checkDim(p.height, 'Cylinder.height', true);
        let center: CadDslPoint2 = [0, 0];
        let from: CadPartDim | undefined = p.from !== undefined ? this.checkDim(p.from, 'Cylinder.from') : undefined;
        if (p.origin !== undefined) {
          if (p.center !== undefined || p.from !== undefined) {
            fail('EXCLUSIVE_INPUT', 'Cylinder accepts either origin or center/from, not both');
          }
          const [ox, oy, oz] = this.checkPoint3(p.origin, 'Cylinder.origin');
          center = [ox, oy];
          from = oz;
        } else if (p.center !== undefined) {
          center = this.checkPoint2(p.center, 'Cylinder.center');
        }
        if (p.centered) {
          const baseZ = from !== undefined ? this.numericValue(from) : 0;
          from = baseZ - this.numericValue(height) / 2;
        }
        const sketchId = this.allocateId('sketch');
        this.emit({
          id: sketchId,
          kind: 'sketch',
          profile: 'circle',
          center,
          radius,
          ...(p.plane ? { plane: p.plane } : {}),
        });
        const solidId = this.allocateId('cylinder', p.id);
        const omitFrom = from === undefined || (!isParam(from) && from === 0);
        return this.emit({
          id: solidId,
          kind: 'extrude',
          sketch: sketchId,
          height,
          ...(omitFrom ? {} : { from }),
        });
      }

      case 'extrude': {
        const p = el.props as unknown as ExtrudeProps;
        if (p.height !== undefined && p.distance !== undefined) {
          fail('EXCLUSIVE_INPUT', 'Extrude accepts height or distance, not both');
        }
        const rawHeight = p.height ?? p.distance;
        if (rawHeight === undefined) {
          fail('INVALID_PARAMETER', 'Extrude requires a nonzero height (or distance)');
        }
        const height = this.checkDim(rawHeight, 'Extrude.height');
        if (this.numericValue(height) === 0) {
          fail('INVALID_PARAMETER', 'Extrude.height must be nonzero');
        }
        const from = p.from !== undefined ? this.checkDim(p.from, 'Extrude.from') : undefined;
        if (p.draft !== undefined && (typeof p.draft !== 'number' || !Number.isFinite(p.draft) || Math.abs(p.draft) >= 89)) {
          fail('INVALID_PARAMETER', 'Extrude.draft must be a finite angle in (-89, 89) degrees');
        }
        const profileEl = this.singleChild(p.children, 'Extrude');
        const sketchId = this.emitSketch(this.readProfile(profileEl));
        const solidId = this.allocateId('extrude', p.id);
        return this.emit({
          id: solidId,
          kind: 'extrude',
          sketch: sketchId,
          height,
          ...(from !== undefined ? { from } : {}),
          ...(p.draft !== undefined ? { draft: p.draft } : {}),
        });
      }

      case 'revolve': {
        const p = el.props as unknown as RevolveProps;
        const direction = p.axis ?? 'y';
        if (direction !== 'x' && direction !== 'y') {
          if (!Array.isArray(direction) || direction.length !== 2 || !direction.every(n => typeof n === 'number' && Number.isFinite(n))) {
            fail('INVALID_PARAMETER', 'Revolve.axis must be "x", "y", or a finite 2D direction vector');
          }
        }
        const origin = p.origin !== undefined ? this.checkPoint2(p.origin, 'Revolve.origin') : ([0, 0] as const);
        const angle = p.angle ?? 360;
        if (typeof angle !== 'number' || !Number.isFinite(angle) || !(angle > 0 && angle <= 360)) {
          fail('INVALID_PARAMETER', 'Revolve.angle must be in (0, 360] degrees');
        }
        const profileEl = this.singleChild(p.children, 'Revolve');
        const sketchId = this.emitSketch(this.readProfile(profileEl));
        const solidId = this.allocateId('revolve', p.id);
        return this.emit({
          id: solidId,
          kind: 'revolve',
          sketch: sketchId,
          axis: { origin, direction },
          angle,
        });
      }

      case 'hole': {
        const p = el.props as unknown as HoleProps;
        const target = this.lowerSolid(this.singleChild(p.children, 'Hole'));
        const center = this.checkPoint2(p.center, 'Hole.center');
        const radius = this.checkDim(p.radius, 'Hole.radius', true);
        const depth = p.depth !== undefined ? this.checkDim(p.depth, 'Hole.depth', true) : undefined;
        const axis = p.axis !== undefined ? this.checkAxis(p.axis, 'Hole.axis') : undefined;
        if (p.side !== undefined && p.side !== 'min' && p.side !== 'max') {
          fail('INVALID_PARAMETER', 'Hole.side must be "min" or "max"');
        }
        const countersink = p.countersink !== undefined ? this.checkDim(p.countersink, 'Hole.countersink', true) : undefined;
        const id = this.allocateId('hole', p.id);
        return this.emit({
          id,
          kind: 'hole',
          target,
          center,
          radius,
          ...(depth !== undefined ? { depth } : {}),
          ...(axis !== undefined ? { axis } : {}),
          ...(p.side !== undefined ? { side: p.side } : {}),
          ...(countersink !== undefined ? { countersink } : {}),
          ...(p.face !== undefined ? { face: p.face } : {}),
        });
      }

      case 'union': {
        const p = el.props as unknown as UnionProps;
        const operands = expandNodes(p.children);
        if (operands.length < 2) {
          fail('CARDINALITY', 'Union requires at least two solid children');
        }
        let acc = this.lowerSolid(operands[0]);
        for (let i = 1; i < operands.length; i++) {
          const tool = this.lowerSolid(operands[i]);
          const isLast = i === operands.length - 1;
          const id = this.allocateId('union', isLast ? p.id : undefined);
          acc = this.emit({ id, kind: 'union', target: acc, tool });
        }
        return acc;
      }

      case 'intersect': {
        const p = el.props as unknown as IntersectProps;
        const operands = expandNodes(p.children);
        if (operands.length < 2) {
          fail('CARDINALITY', 'Intersect requires at least two solid children');
        }
        let acc = this.lowerSolid(operands[0]);
        for (let i = 1; i < operands.length; i++) {
          const tool = this.lowerSolid(operands[i]);
          const isLast = i === operands.length - 1;
          const id = this.allocateId('intersect', isLast ? p.id : undefined);
          acc = this.emit({ id, kind: 'intersect', target: acc, tool });
        }
        return acc;
      }

      case 'difference': {
        const p = el.props as unknown as DifferenceProps;
        const children = expandNodes(p.children);
        const hasSlots = children.some(c => c.kind === 'target' || c.kind === 'tools');
        let targetEl: ResolvedDslElement;
        let toolEls: ResolvedDslElement[];

        if (hasSlots) {
          const targets = children.filter(c => c.kind === 'target');
          const tools = children.filter(c => c.kind === 'tools');
          if (targets.length !== 1 || tools.length !== 1 || children.length !== 2) {
            fail('CARDINALITY', 'Difference with slots requires exactly one <Target> and one <Tools>');
          }
          const targetProps = targets[0].props as unknown as TargetProps;
          const toolsProps = tools[0].props as unknown as ToolsProps;
          targetEl = this.singleChild(targetProps.children, 'Target');
          toolEls = expandNodes(toolsProps.children);
          if (toolEls.length < 1) {
            fail('CARDINALITY', 'Tools requires at least one solid child');
          }
        } else {
          if (children.length < 2) {
            fail('CARDINALITY', 'Difference requires a target solid followed by at least one tool solid');
          }
          [targetEl, ...toolEls] = children;
        }

        let acc = this.lowerSolid(targetEl);
        for (let i = 0; i < toolEls.length; i++) {
          const tool = this.lowerSolid(toolEls[i]);
          const isLast = i === toolEls.length - 1;
          const id = this.allocateId('difference', isLast ? p.id : undefined);
          acc = this.emit({ id, kind: 'difference', target: acc, tool });
        }
        return acc;
      }

      case 'translate': {
        const p = el.props as unknown as TranslateProps;
        const target = this.lowerSolid(this.singleChild(p.children, 'Translate'));
        const offset = this.checkPoint3(p.offset, 'Translate.offset');
        const id = this.allocateId('translate', p.id);
        return this.emit({ id, kind: 'translate', target, offset });
      }

      case 'rotate': {
        const p = el.props as unknown as RotateProps;
        const target = this.lowerSolid(this.singleChild(p.children, 'Rotate'));
        const axis = this.checkAxis(p.axis, 'Rotate.axis');
        if (typeof p.angle !== 'number' || !Number.isFinite(p.angle)) {
          fail('INVALID_PARAMETER', 'Rotate.angle must be a finite number of degrees');
        }
        const pivot = p.pivot !== undefined ? this.checkPoint3(p.pivot, 'Rotate.pivot') : undefined;
        const id = this.allocateId('rotate', p.id);
        return this.emit({
          id,
          kind: 'rotate',
          target,
          axis,
          angle: p.angle,
          ...(pivot !== undefined ? { pivot } : {}),
        });
      }

      case 'fillet': {
        const p = el.props as unknown as FilletProps;
        const target = this.lowerSolid(this.singleChild(p.children, 'Fillet'));
        const radius = this.checkDim(p.radius, 'Fillet.radius', true);
        const edges = this.resolveEdges(target, 'Fillet', p.edges, p.selector, p.select);
        const id = this.allocateId('fillet', p.id);
        return this.emit({
          id,
          kind: 'fillet',
          target,
          edges,
          radius,
          ...(p.section !== undefined ? { section: p.section } : {}),
        });
      }

      case 'chamfer': {
        const p = el.props as unknown as ChamferProps;
        const target = this.lowerSolid(this.singleChild(p.children, 'Chamfer'));
        const distance = this.checkDim(p.distance, 'Chamfer.distance', true);
        const edges = this.resolveEdges(target, 'Chamfer', p.edges, p.selector, p.select);
        const id = this.allocateId('chamfer', p.id);
        return this.emit({
          id,
          kind: 'chamfer',
          target,
          edges,
          distance,
        });
      }

      case 'shell': {
        const p = el.props as unknown as ShellProps;
        const target = this.lowerSolid(this.singleChild(p.children, 'Shell'));
        const thickness = this.checkDim(p.thickness, 'Shell.thickness', true);
        const open = this.resolveShellOpenFaces(target, p.open, p.openFaces, p.select);
        const id = this.allocateId('shell', p.id);
        return this.emit({
          id,
          kind: 'shell',
          target,
          thickness,
          ...(open !== undefined ? { open } : {}),
          ...(p.floorThickness !== undefined ? { floorThickness: p.floorThickness } : {}),
          ...(p.ceilingThickness !== undefined ? { ceilingThickness: p.ceilingThickness } : {}),
          ...(p.join !== undefined ? { join: p.join } : {}),
        });
      }

      case 'draft': {
        const p = el.props as unknown as DraftProps;
        const target = this.lowerSolid(this.singleChild(p.children, 'Draft'));
        if (typeof p.angle !== 'number' || !Number.isFinite(p.angle) || p.angle === 0 || Math.abs(p.angle) >= 45) {
          fail('INVALID_PARAMETER', 'Draft.angle must be a finite nonzero angle in (-45, 45) degrees');
        }
        const pull = p.pull !== undefined ? this.checkDraftPull(p.pull, 'Draft.pull') : undefined;
        const neutral = p.neutral !== undefined ? this.checkDim(p.neutral, 'Draft.neutral') : undefined;
        let hingeEdge: string | undefined;
        if (p.hingeEdge !== undefined) {
          if (typeof p.hingeEdge !== 'string' || p.hingeEdge.length === 0) {
            fail('INVALID_PARAMETER', 'Draft.hingeEdge must be a non-empty persistent edge name');
          }
          if (neutral !== undefined) {
            fail('EXCLUSIVE_INPUT', 'Draft accepts either neutral or hingeEdge, not both');
          }
          if (pull?.isVector) {
            fail('INVALID_PARAMETER', 'Draft with hingeEdge requires a cardinal pull axis (or omitted pull for rotated stock)');
          }
          hingeEdge = p.hingeEdge;
        }
        const faces = this.resolveFaces(target, 'Draft', p.faces, p.selector, p.select);
        if (hingeEdge !== undefined && faces.length !== 1) {
          fail('CARDINALITY', `Draft with hingeEdge requires exactly one face, received ${faces.length}`);
        }
        const id = this.allocateId('draft', p.id);
        return this.emit({
          id,
          kind: 'draft',
          target,
          faces,
          angle: p.angle,
          ...(pull !== undefined ? { pull: pull.value } : {}),
          ...(neutral !== undefined ? { neutral } : {}),
          ...(hingeEdge !== undefined ? { hingeEdge } : {}),
        });
      }

      case 'mirror': {
        const p = el.props as unknown as MirrorProps;
        const target = this.lowerSolid(this.singleChild(p.children, 'Mirror'));
        const plane = p.plane as unknown;
        if (plane !== 'xy' && plane !== 'xz' && plane !== 'yz') {
          fail('INVALID_PARAMETER', `Mirror.plane must be 'xy', 'xz', or 'yz'`);
        }
        if (p.keep !== undefined && typeof p.keep !== 'boolean') {
          fail('INVALID_PARAMETER', 'Mirror.keep must be a boolean');
        }
        const keep = p.keep ?? true;
        const at = p.at ?? 0;
        if (typeof at !== 'number' || !Number.isFinite(at)) {
          fail('INVALID_PARAMETER', 'Mirror.at must be a finite number in mm');
        }
        if (at === 0) {
          const id = this.allocateId('mirror', p.id);
          return this.emit({ id, kind: 'mirror', target, plane: plane as CadMirrorPlane, keep });
        }
        const axisIndex = plane === 'yz' ? 0 : plane === 'xz' ? 1 : 2;
        const shift = (value: number): readonly [number, number, number] => {
          const offset: [number, number, number] = [0, 0, 0];
          offset[axisIndex] = value;
          return offset;
        };
        const toOriginId = this.allocateId('translate');
        this.emit({ id: toOriginId, kind: 'translate', target, offset: shift(-at) });
        const mirroredId = this.allocateId('mirror');
        this.emit({ id: mirroredId, kind: 'mirror', target: toOriginId, plane: plane as CadMirrorPlane, keep });
        const finalId = this.allocateId('translate', p.id);
        return this.emit({ id: finalId, kind: 'translate', target: mirroredId, offset: shift(at) });
      }

      case 'split': {
        const p = el.props as unknown as SplitProps & { readonly axis?: unknown; readonly normal?: unknown };
        const hasAxis = p.axis !== undefined;
        const hasNormal = p.normal !== undefined;
        if (hasAxis && hasNormal) {
          fail('EXCLUSIVE_INPUT', 'Split accepts either axis or normal, not both');
        }
        if (!hasAxis && !hasNormal) {
          fail('INVALID_PARAMETER', 'Split requires either axis or normal');
        }
        const at = this.checkDim(p.at, 'Split.at');
        const target = this.lowerSolid(this.singleChild(p.children, 'Split'));
        const id = this.allocateId('split', p.id);
        if (hasAxis) {
          const axis = this.checkAxis(p.axis, 'Split.axis');
          return this.emit({ id, kind: 'split', target, axis, at });
        }
        const normal = this.checkPoint3(p.normal, 'Split.normal');
        const nx = this.numericValue(normal[0]);
        const ny = this.numericValue(normal[1]);
        const nz = this.numericValue(normal[2]);
        if (!(Math.hypot(nx, ny, nz) > 1e-12)) {
          fail('INVALID_PARAMETER', 'Split.normal must be a nonzero 3D vector');
        }
        return this.emit({ id, kind: 'split', target, normal, at });
      }

      case 'loft': {
        const p = el.props as unknown as LoftProps;
        const sectionEls = expandNodes(p.children);
        if (sectionEls.length < 2 || sectionEls.length > 64) {
          fail('CARDINALITY', `Loft requires between 2 and 64 <LoftSection> children, received ${sectionEls.length}`);
        }
        for (const secEl of sectionEls) {
          if (secEl.kind !== 'loft-section') {
            fail('TYPE', `Loft accepts <LoftSection> children only, received ${secEl.kind}`);
          }
        }
        if (p.smooth !== undefined && typeof p.smooth !== 'boolean') {
          fail('INVALID_PARAMETER', 'Loft.smooth must be a boolean');
        }
        const hasGuide = p.guide !== undefined;
        const hasGuides = p.guides !== undefined;
        if (hasGuide && hasGuides) {
          fail('EXCLUSIVE_INPUT', 'Loft accepts either guide or guides, not both');
        }
        let guide: LoftInput['guide'] | undefined;
        if (hasGuide) {
          guide = this.checkLoftGuide(p.guide, 'Loft.guide');
        }
        let guides: LoftInput['guides'] | undefined;
        if (hasGuides) {
          if (p.smooth === true) {
            fail('INVALID_PARAMETER', 'Loft with two guides requires ruled sections (smooth cannot be true)');
          }
          if (sectionEls.length !== 2 && sectionEls.length !== 3) {
            fail('CARDINALITY', `Loft with two guides requires 2 or 3 <LoftSection> children, received ${sectionEls.length}`);
          }
          if (!Array.isArray(p.guides) || p.guides.length !== 2) {
            fail('INVALID_PARAMETER', 'Loft.guides must be a 2-tuple of quadratic-bezier guides');
          }
          const g0 = this.checkLoftGuide(p.guides[0], 'Loft.guides[0]');
          const g1 = this.checkLoftGuide(p.guides[1], 'Loft.guides[1]');
          if (g0.kind !== 'quadratic-bezier' || g1.kind !== 'quadratic-bezier') {
            fail('INVALID_PARAMETER', 'Loft.guides entries must have kind "quadratic-bezier"');
          }
          guides = [g0, g1];
        }

        const sections: CadPartLoftSection[] = [];
        let mode: 'z' | 'frame' | null = null;
        let prevZ: number | null = null;

        for (let i = 0; i < sectionEls.length; i++) {
          const sp = sectionEls[i].props as unknown as LoftSectionProps & { readonly z?: unknown; readonly frame?: unknown };
          const hasZ = sp.z !== undefined;
          const hasFrame = sp.frame !== undefined;
          if (hasZ && hasFrame) {
            fail('EXCLUSIVE_INPUT', `LoftSection[${i}] accepts either z or frame, not both`);
          }
          if (!hasZ && !hasFrame) {
            fail('INVALID_PARAMETER', `LoftSection[${i}] requires either z or frame`);
          }
          const sectionMode = hasZ ? 'z' : 'frame';
          if (mode !== null && mode !== sectionMode) {
            fail('EXCLUSIVE_INPUT', 'Loft sections must all use z or all use frame, not a mix');
          }
          mode = sectionMode;

          const profileEl = this.singleChild(sp.children, `LoftSection[${i}]`);
          const profileSpec = this.readProfile(profileEl);
          if (profileSpec.holes?.length) {
            fail('INVALID_PARAMETER', `LoftSection[${i}] profile cannot contain voids/holes`);
          }
          const sketchId = this.emitSketch(profileSpec);

          if (hasZ) {
            const z = this.checkDim(sp.z, `LoftSection[${i}].z`);
            const zNum = this.numericValue(z);
            if (prevZ !== null && !(zNum > prevZ)) {
              fail('INVALID_PARAMETER', `LoftSection[${i}].z (${zNum}) must be strictly greater than previous section z (${prevZ})`);
            }
            prevZ = zNum;
            sections.push({ sketch: sketchId, z });
          } else {
            const frame = this.checkLoftSectionFrame(sp.frame, `LoftSection[${i}].frame`);
            sections.push({ sketch: sketchId, frame });
          }
        }

        const id = this.allocateId('loft', p.id);
        return this.emit({
          id,
          kind: 'loft',
          sections,
          ...(p.smooth !== undefined ? { smooth: p.smooth } : {}),
          ...(guide !== undefined ? { guide } : {}),
          ...(guides !== undefined ? { guides } : {}),
        });
      }

      case 'sweep': {
        const p = el.props as unknown as SweepProps & {
          readonly path?: unknown;
          readonly curve?: unknown;
          readonly mode?: unknown;
          readonly guide?: unknown;
          readonly sectionLaw?: unknown;
          readonly frameLaw?: unknown;
        };
        const hasPath = p.path !== undefined;
        const hasCurve = p.curve !== undefined;
        if (hasPath && hasCurve) {
          fail('EXCLUSIVE_INPUT', 'Sweep accepts either path or curve, not both');
        }
        if (!hasPath && !hasCurve) {
          fail('INVALID_PARAMETER', 'Sweep requires either path or curve');
        }

        const profileEl = this.singleChild(p.children, 'Sweep');
        const profileSpec = this.readProfile(profileEl);

        if (hasPath) {
          if (p.mode !== undefined || p.guide !== undefined || p.sectionLaw !== undefined || p.frameLaw !== undefined) {
            fail('EXCLUSIVE_INPUT', 'Sweep mode, guide, sectionLaw, and frameLaw apply only with curve, not stepped path');
          }
          if (profileSpec.holes?.length) {
            fail('INVALID_PARAMETER', 'Stepped Sweep requires a single outer loop without voids/holes; use curve for holed profiles');
          }
          if (!Array.isArray(p.path) || p.path.length < 1 || p.path.length > 64) {
            fail('INVALID_PARAMETER', 'Sweep.path must list between 1 and 64 steps');
          }
          const steps: CadPartSweepStep[] = p.path.map((step, i) => {
            if (!step || typeof step !== 'object' || Array.isArray(step)) {
              fail('INVALID_PARAMETER', `Sweep.path[${i}] must be a straight or bend step object`);
            }
            const raw = step as Record<string, unknown>;
            if (raw.kind === 'straight') {
              return {
                kind: 'straight',
                length: this.checkDim(raw.length, `Sweep.path[${i}].length`, true),
              };
            }
            if (raw.kind === 'bend') {
              const radius = this.checkDim(raw.radius, `Sweep.path[${i}].radius`, true);
              if (typeof raw.angle !== 'number' || !Number.isFinite(raw.angle) || !(raw.angle > 0 && raw.angle <= 180)) {
                fail('INVALID_PARAMETER', `Sweep.path[${i}].angle must be a finite angle in (0, 180] degrees`);
              }
              if (raw.toward !== 'x' && raw.toward !== '-x' && raw.toward !== 'y' && raw.toward !== '-y') {
                fail('INVALID_PARAMETER', `Sweep.path[${i}].toward must be 'x', '-x', 'y', or '-y'`);
              }
              return {
                kind: 'bend',
                radius,
                angle: raw.angle,
                toward: raw.toward,
              };
            }
            fail('INVALID_PARAMETER', `Sweep.path[${i}].kind must be 'straight' or 'bend'`);
          });
          const sketchId = this.emitSketch(profileSpec);
          const id = this.allocateId('sweep', p.id);
          return this.emit({
            id,
            kind: 'sweep',
            sketch: sketchId,
            path: steps,
          });
        }

        const curve = this.checkNurbsCurvePath(p.curve, 'Sweep.curve');
        let mode: CadSweepCurveMode | undefined;
        if (p.mode !== undefined) {
          if (p.mode !== 'exact' && p.mode !== 'exact-straight') {
            fail('INVALID_PARAMETER', 'Sweep.mode must be "exact" or "exact-straight"');
          }
          mode = p.mode;
        }
        let guide: CadSweepCurvePath | undefined;
        if (p.guide !== undefined) {
          if (mode !== 'exact') {
            fail('INVALID_PARAMETER', 'Sweep.guide requires mode="exact"');
          }
          guide = this.checkNurbsCurvePath(p.guide, 'Sweep.guide');
        }
        let frameLaw: CadSweepFrameLaw | undefined;
        if (p.frameLaw !== undefined) {
          if (mode !== 'exact') {
            fail('INVALID_PARAMETER', 'Sweep.frameLaw requires mode="exact"');
          }
          if (p.frameLaw === 'frenet' || p.frameLaw === 'binormal') {
            frameLaw = p.frameLaw;
          } else if (
            p.frameLaw
            && typeof p.frameLaw === 'object'
            && !Array.isArray(p.frameLaw)
            && (p.frameLaw as { kind?: unknown }).kind === 'fixed'
          ) {
            const direction = this.checkNonZeroTuple3((p.frameLaw as { direction?: unknown }).direction, 'Sweep.frameLaw.direction');
            frameLaw = { kind: 'fixed', direction: [direction[0], direction[1], direction[2]] };
          } else {
            fail('INVALID_PARAMETER', 'Sweep.frameLaw must be "frenet", "binormal", or { kind: "fixed", direction: [dx, dy, dz] }');
          }
        }
        let sectionLaw: CadSweepSectionLaw | undefined;
        if (p.sectionLaw !== undefined) {
          if (mode !== 'exact') {
            fail('INVALID_PARAMETER', 'Sweep.sectionLaw requires mode="exact"');
          }
          if (!p.sectionLaw || typeof p.sectionLaw !== 'object' || Array.isArray(p.sectionLaw)) {
            fail('INVALID_PARAMETER', 'Sweep.sectionLaw must be a section law object');
          }
          sectionLaw = p.sectionLaw as CadSweepSectionLaw;
        }
        const sketchId = this.emitSketch(profileSpec);
        const id = this.allocateId('sweep', p.id);
        return this.emit({
          id,
          kind: 'sweep-curve',
          sketch: sketchId,
          path: curve,
          ...(guide !== undefined ? { guide } : {}),
          ...(sectionLaw !== undefined ? { sectionLaw } : {}),
          ...(frameLaw !== undefined ? { frameLaw } : {}),
          ...(mode !== undefined ? { mode } : {}),
        });
      }

      case 'rib': {
        const p = el.props as unknown as RibProps;
        const target = this.lowerSolid(this.singleChild(p.children, 'Rib'));
        const min = this.checkPoint3(p.min, 'Rib.min');
        const max = this.checkPoint3(p.max, 'Rib.max');
        for (let axis = 0; axis < 3; axis++) {
          if (!(this.numericValue(max[axis]) > this.numericValue(min[axis]))) {
            fail('INVALID_PARAMETER', `Rib requires max > min on all three axes (failed on ${'xyz'[axis]})`);
          }
        }
        const id = this.allocateId('rib', p.id);
        return this.emit({
          id,
          kind: 'rib',
          target,
          min,
          max,
        });
      }

      case 'linear-pattern': {
        const p = el.props as unknown as LinearPatternProps;
        const target = this.lowerSolid(this.singleChild(p.children, 'LinearPattern'));
        const axis = this.checkAxis(p.axis, 'LinearPattern.axis');
        const spacing = this.checkDim(p.spacing, 'LinearPattern.spacing');
        if (this.numericValue(spacing) === 0) {
          fail('INVALID_PARAMETER', 'LinearPattern.spacing must be nonzero');
        }
        const count = this.checkPositiveInt(p.count, 'LinearPattern.count', 2);
        const id = this.allocateId('linear_pattern', p.id);
        return this.emit({ id, kind: 'linear-pattern', target, axis, spacing, count });
      }

      case 'circular-pattern': {
        const p = el.props as unknown as CircularPatternProps;
        const target = this.lowerSolid(this.singleChild(p.children, 'CircularPattern'));
        const axis = p.axis !== undefined ? this.checkAxis(p.axis, 'CircularPattern.axis') : 'z';
        const count = this.checkPositiveInt(p.count, 'CircularPattern.count', 2);
        if (p.angle !== undefined && p.span !== undefined) {
          fail('EXCLUSIVE_INPUT', 'CircularPattern accepts angle or span, not both');
        }
        let stepAngle: number;
        if (p.angle !== undefined) {
          if (typeof p.angle !== 'number' || !Number.isFinite(p.angle) || p.angle === 0 || Math.abs(p.angle) > 360) {
            fail('INVALID_PARAMETER', 'CircularPattern.angle must be a finite nonzero number of degrees in [-360, 360]');
          }
          stepAngle = p.angle;
          if (axis !== 'z' && Math.round(stepAngle / 90) * 90 !== stepAngle) {
            fail(
              'INVALID_PARAMETER',
              `CircularPattern about "${axis}" requires a step angle that is a multiple of 90° (got ${stepAngle}°)`,
            );
          }
        } else {
          const span = p.span ?? 360;
          if (typeof span !== 'number' || !Number.isFinite(span) || !(span > 0 && span <= 360)) {
            fail('INVALID_PARAMETER', 'CircularPattern.span must be in (0, 360] degrees');
          }
          stepAngle = Math.round((span >= 360 ? 360 / count : span / (count - 1)) * 1e6) / 1e6;
          if (stepAngle === 0) {
            fail('INVALID_PARAMETER', `CircularPattern computed step angle must be nonzero (count=${count}, span=${span})`);
          }
          if (axis !== 'z' && Math.round(stepAngle / 90) * 90 !== stepAngle) {
            fail(
              'INVALID_PARAMETER',
              `CircularPattern about "${axis}" requires a step angle that is a multiple of 90° (computed ${stepAngle}° for count=${count}, span=${span})`,
            );
          }
        }
        const pivot = p.pivot !== undefined ? this.checkPoint3(p.pivot, 'CircularPattern.pivot') : undefined;
        const id = this.allocateId('circular_pattern', p.id);
        return this.emit({
          id,
          kind: 'circular-pattern',
          target,
          axis,
          angle: stepAngle,
          count,
          ...(pivot !== undefined ? { pivot } : {}),
        });
      }

      default:
        fail('TYPE', `Expected a solid-producing CAD element, received ${el.kind}`);
    }
  }

  finish(): { doc: CadPartDocument; cachedSnapshot: CadPartSnapshot | null } {
    return { doc: this.buildCurrentDocument(), cachedSnapshot: this.lastSnapshot };
  }
}

function compileInternal(element: React.ReactNode): { doc: CadPartDocument; cachedSnapshot: CadPartSnapshot | null } {
  const roots = expandNodes(element);
  if (roots.length !== 1) {
    fail('CARDINALITY', `compileCadElement expects a single root <Part> or solid element, received ${roots.length}`);
  }
  const root = roots[0];
  if (root.kind === 'part') {
    const props = root.props as unknown as PartProps;
    const units = props.units ?? 'mm';
    if (units !== 'mm') {
      fail('INVALID_PARAMETER', `Unsupported Part units "${String(units)}"; only "mm" is supported`);
    }
    const session = new DslCompilerSession(props.parameters);
    const children = expandNodes(props.children);
    if (children.length < 1) {
      fail('CARDINALITY', 'Part requires at least one solid child');
    }
    for (const child of children) {
      session.lowerSolid(child);
    }
    return session.finish();
  }

  const session = new DslCompilerSession();
  session.lowerSolid(root);
  return session.finish();
}

/**
 * Compile a declarative React CAD JSX element tree directly into a `@barocss/cad`
 * `CadPartDocument` without requiring a DOM, jsdom, or browser environment.
 */
export function compileCadElement(element: React.ReactElement): CadPartDocument {
  return compileInternal(element).doc;
}

/**
 * Compile a declarative React CAD JSX element tree and immediately evaluate it
 * into exact B-rep geometry using `@barocss/cad`'s `evaluateCadPart`.
 */
export function evaluateCadElement(
  element: React.ReactElement,
  options?: CadPartEvaluationOptions,
): CadPartSnapshot {
  const { doc, cachedSnapshot } = compileInternal(element);
  if (cachedSnapshot && options === undefined) {
    return reevaluate(cachedSnapshot, { document: doc });
  }
  return evaluateCadPart(doc, undefined, options);
}
