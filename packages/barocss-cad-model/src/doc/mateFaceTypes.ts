// Pure document-level mate curve segment and face geometry table types (zero upward dependencies).
import type { Vec3 } from './refTypes';

export type CurveSegment =
  | { kind: 'line'; start: Vec3; end: Vec3 }
  | { kind: 'arc'; center: Vec3; axis: Vec3; radius: number; start: Vec3; end: Vec3; sweep: number }
  | { kind: 'nurbs'; degree: number; knots: number[]; controlPoints: Vec3[]; weights: number[] };

/**
 * A face's (or an edge's) exact geometry in its part's own coordinates. O24 (c): besides flat and round faces, a
 * sphere (its centre), a cone (its apex, the axis toward its base, the half-angle in radians), a straight edge (its
 * start, its direction, its length), a circular edge (its centre, its normal, its radius; an arc's ends), a general
 * piecewise/NURBS curve, and a straight or circular-arc slot. A flat face's `centre` is its area centroid; a round
 * face's, cone's or slot's `span` its extent along the axis from `point`.
 */
export type MateFace =
  | { kind: 'plane'; point: Vec3; normal: Vec3; centre?: Vec3; /** Derived connector X for fastened only; never stored as a reference. */ x?: Vec3 }
  | { kind: 'cylinder'; point: Vec3; axis: Vec3; radius: number; outer: boolean; span?: [number, number] }
  | { kind: 'sphere'; point: Vec3; radius: number; outer: boolean }
  | { kind: 'cone'; point: Vec3; axis: Vec3; half: number; outer: boolean; span?: [number, number] }
  | { kind: 'line'; point: Vec3; axis: Vec3; length: number }
  | { kind: 'circle'; point: Vec3; axis: Vec3; radius: number; ends?: [Vec3, Vec3] }
  | { kind: 'curve'; point: Vec3; segments: CurveSegment[]; closed?: boolean; length: number }
  | {
      kind: 'slot';
      slotKind: 'straight' | 'arc';
      point: Vec3;
      end: Vec3;
      axis: Vec3;
      radius: number;
      length: number;
      center?: Vec3;
      arcRadius?: number;
      sweep?: number;
      span?: [number, number];
    };

export type FaceTable = Record<string, MateFace>;
